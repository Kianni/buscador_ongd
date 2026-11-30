import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { contarPorCategoria, posiblesDuplicados } from '../../lib/informe.mjs';
import { procesarTelefonos, procesarUrl, SEPARADOR } from '../../lib/contacto.mjs';
import { crearGeocodificador, RUTA_CACHE } from './geocodificador.mjs';

export const PREFIJO_FUENTE = 'CAN';

export const addCodeEntidad = item =>
  `${PREFIJO_FUENTE}:${item.numero_registro}`;

const AREA_POR_NOMBRE = Object.freeze({
  discapacidad: 'DISCAPACIDAD',
  'exclusion social': 'INCLUSION_SOCIAL',
  'tercera edad': 'MAYORES',
  'menores y juventud': 'INFANCIA_Y_JUVENTUD',
  mujer: 'MUJER',
  voluntariado: 'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  drogodependencia: 'SALUD_Y_ATENCION_SOCIOSANITARIA',
});

// Equivalencias aprobadas para áreas que no se resuelven por el nombre del área.
// Proceden del mapeo canario revisado en la rama entrega_1_canarias.
const AMBITO_POR_SUBAREA = Object.freeze({
  varios: Object.freeze({
    'asociaciones culturales deportivas socio-educativas socio-culturales': 'CULTURA_Y_DESARROLLO_COMUNITARIO',
    'asociaciones de enfermos ongs relacionadas con el area socio-sanitaria organizaciones relacionadas con autoayuda terapias y salud': 'SALUD_Y_ATENCION_SOCIOSANITARIA',
    'comedores sociales casas hogar comunidades religiosas talleres sociales desarrollo social e insercion social y fomento y empleo': 'INCLUSION_SOCIAL',
    'asociacion de igualdad lgtbi': 'INCLUSION_SOCIAL',
    migracion: 'MIGRACION',
    'asociaciones de vecinos y juveniles': 'CULTURA_Y_DESARROLLO_COMUNITARIO',
  }),
  voluntariado: Object.freeze({
    'servicios sociales': 'SALUD_Y_ATENCION_SOCIOSANITARIA',
  }),
});

const PROVINCIAS_CANARIAS = Object.freeze({
  '35': 'Las Palmas',
  '38': 'Santa Cruz de Tenerife',
});

const normalizarClave = texto => String(texto ?? '')
  .trim()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\s+/g, ' ');

const texto = valor => {
  if (valor === null || valor === undefined) return null;
  const limpio = String(valor).replace(/\s+/g, ' ').trim();
  return !limpio || /^_u$/i.test(limpio) ? null : limpio;
};

const marcador = valor => typeof valor === 'string' && /^_u$/i.test(valor.trim());
const firmaDe = fila => JSON.stringify(
  Object.fromEntries(Object.entries(fila).sort(([a], [b]) => a.localeCompare(b))),
);

const CAMPOS_ACTIVIDAD = new Set([
  'area_id',
  'area_nombre',
  'subarea_id',
  'subarea_nombre',
]);

const firmaSinActividad = fila => JSON.stringify(
  Object.fromEntries(
    Object.entries(fila)
      .filter(([campo]) => !CAMPOS_ACTIVIDAD.has(campo))
      .sort(([a], [b]) => a.localeCompare(b)),
  ),
);

export function mapStreetAddress(fila) {
  const tipo = texto(fila.direccion_tipo_via);
  const via = texto(fila.direccion_nombre_via);
  const numero = texto(fila.direccion_numero);
  const complemento = texto(fila.direccion_complemento);
  const tipoNormalizado = normalizarClave(tipo);
  const viaNormalizada = normalizarClave(via);
  const calle = tipo && via &&
    viaNormalizada !== tipoNormalizado &&
    !viaNormalizada.startsWith(`${tipoNormalizado} `)
    ? `${tipo} ${via}`
    : via ?? tipo;
  const partes = calle ? [calle] : [];

  const numeroNormalizado = normalizarClave(numero);
  const calleNormalizada = normalizarClave(calle);
  if (numero && calleNormalizada !== numeroNormalizado &&
    !calleNormalizada.endsWith(` ${numeroNormalizado}`)) partes.push(numero);
  if (complemento && !partes.some(p => normalizarClave(p) === normalizarClave(complemento))) {
    partes.push(complemento);
  }

  return partes.length ? partes.join(', ') : null;
}

function crearContacto(fila, numeroFila, avisos, reparados, id) {
  const contactos = [];
  for (const campo of ['telefono_1', 'telefono_2']) {
    const bruto = texto(fila[campo]);
    if (!bruto) continue;

    const entrada = bruto.replace(/^\(34\)\s*/, '+34');
    const resultado = procesarTelefonos(entrada);
    if (resultado.valor) contactos.push(resultado.valor);

    if (resultado.estado === 'reparado') {
      reparados.push({
        fila: numeroFila, id, campo, categoria: 'formato',
        antes: bruto, despues: resultado.valor,
        motivo: 'Prefijo o formato telefónico normalizado; se conserva solo si el resultado es válido.',
      });
    } else if (resultado.estado === 'conservado') {
      avisos.push({
        fila: numeroFila, id, campo, categoria: 'formato',
        mensaje: `No se puede validar el teléfono; se conserva el original "${bruto}".`,
      });
    }
  }
  return contactos.length ? [...new Set(contactos)].join(SEPARADOR) : null;
}

function informeInicial(leidos) {
  return {
    fuente: 'Canarias',
    resumen: {
      leidos, cargados: 0, rechazados: 0, duplicados: 0,
      con_reparaciones: 0, con_avisos: 0,
      geolocalizadas: 0, sin_geolocalizacion: 0,
    },
    rechazados: [],
    duplicados: [],
    reparados: [],
    avisos: [],
    geolocalizacion: [],
    posibles_duplicados: [],
    marcadores_sin_dato: {},
    campos_vacios: {},
    sin_dato_en_origen: {},
  };
}

function contarAusencias(filas, informe) {
  const marcadores = [
    'direccion_complemento', 'direccion_provincia_id',
    'direccion_provincia_nombre', 'direccion_municipio_nombre',
    'direccion_isla_id', 'direccion_isla_nombre',
    'telefono_1', 'telefono_2', 'pagina_web', 'area_id',
    'area_nombre', 'subarea_id', 'subarea_nombre',
  ];
  const opcionales = ['direccion_tipo_via'];

  for (const campo of marcadores) {
    informe.marcadores_sin_dato[campo] = filas.filter(f => marcador(f[campo])).length;
  }
  for (const campo of opcionales) {
    informe.campos_vacios[campo] = filas.filter(f => !texto(f[campo]) && !marcador(f[campo])).length;
  }

  // La fuente incluye entidades con domicilio fuera del archipiélago; para ellas la isla no aplica.
  informe.sin_dato_en_origen.isla_no_aplica = filas.filter(f => {
    const provincia = texto(f.direccion_provincia_id);
    return provincia && !PROVINCIAS_CANARIAS[provincia] && marcador(f.direccion_isla_id);
  }).length;
}

export const mapIntoGlobal = fila => {
  const area = normalizarClave(fila.area_nombre);
  const subarea = normalizarClave(fila.subarea_nombre);

  if (!area) {
    return { ambito: null, aviso: null };
  }

  if (area === 'voluntariado') {
    return {
      ambito: AREA_POR_NOMBRE[area] ?? null,
      aviso: AMBITO_POR_SUBAREA[area]?.[subarea] ?? null,
    };
  }

  if (area === 'varios') {
    return {
      ambito: AMBITO_POR_SUBAREA[area]?.[subarea] ?? null,
      aviso: null,
    };
  }

  return {
    ambito: AREA_POR_NOMBRE[area] ?? null,
    aviso: null,
  };
};

export const groupByRegistration = data => {
  const groups = new Map();

  for (const item of data) {
    const registration = texto(item?.numero_registro);

    if (!groups.has(registration)) {
      groups.set(registration, []);
    }

    groups.get(registration).push(item);
  }

  return groups;
};

export const chooseArea = rows =>
  rows.find(row => mapIntoGlobal(row).ambito !== null);

const selectRowsByRegistration = data => {
  const selected = new Map();

  for (const [registration, rows] of groupByRegistration(data)) {
    const id = texto(registration);

    if (!id) {
      continue;
    }

    selected.set(id, chooseArea(rows) ?? rows[0]);
  }

  return selected;
};

function areaDe(fila) {
  return mapIntoGlobal(fila).ambito;
}

function municipioYProvincia(fila, numeroFila, informe, reparados, id) {
  const codigoLocalidad = texto(fila.direccion_municipio_id);
  const nombreLocalidad = texto(fila.direccion_municipio_nombre);
  let codigoProvincia = texto(fila.direccion_provincia_id);
  let nombreProvincia = texto(fila.direccion_provincia_nombre);

  if ((!codigoProvincia || !nombreProvincia) && codigoLocalidad) {
    const prefijo = codigoLocalidad.slice(0, 2);
    if (PROVINCIAS_CANARIAS[prefijo]) {
      if (!codigoProvincia) codigoProvincia = prefijo;
      if (!nombreProvincia) nombreProvincia = PROVINCIAS_CANARIAS[prefijo];
      reparados.push({
        fila: numeroFila, id, campo: 'direccion_provincia_id/nombre',
        categoria: 'semantico',
        antes: `${fila.direccion_provincia_id ?? ''} ${fila.direccion_provincia_nombre ?? ''}`.trim(),
        despues: `${codigoProvincia} ${nombreProvincia}`,
        motivo: 'Provincia recuperada del prefijo del código municipal.',
      });
    }
  }

  if (!codigoLocalidad || !nombreLocalidad) {
    informe.rechazados.push({
      fila: numeroFila, id, campo: 'direccion_municipio_id/nombre',
      categoria: 'faltante',
      motivo: 'Falta el código o el nombre de municipio; no se inventa una localidad.',
    });
    return null;
  }
  if (!codigoProvincia || !nombreProvincia) {
    informe.rechazados.push({
      fila: numeroFila, id, campo: 'direccion_provincia_id/nombre',
      categoria: 'faltante',
      motivo: 'Falta el código o el nombre de provincia.',
    });
    return null;
  }
  if (!/^\d{5}$/.test(codigoLocalidad) || !/^\d{2}$/.test(codigoProvincia) ||
    codigoLocalidad.slice(0, 2) !== codigoProvincia) {
    informe.rechazados.push({
      fila: numeroFila, id, campo: 'direccion_municipio_id/provincia_id',
      categoria: 'semantico',
      motivo: `El código municipal "${codigoLocalidad}" no corresponde a la provincia "${codigoProvincia}".`,
    });
    return null;
  }

  return {
    codigo: codigoLocalidad,
    nombre: nombreLocalidad,
    en_provincia: { codigo: codigoProvincia, nombre: nombreProvincia },
  };
}

function registrarDuplicado(
  fila,
  numeroFila,
  id,
  primero,
  informe,
  conservada = primero,
) {
  const areaConservada = texto(conservada.datos.area_nombre);
  const areaRepetida = texto(fila.area_nombre);
  const identico = firmaDe(fila) === primero.firma;

  const notaArea = areaConservada !== areaRepetida
    ? ` Área repetida "${areaRepetida ?? 'sin dato'}"; se conserva "${areaConservada ?? 'sin dato'}".`
    : '';

  informe.duplicados.push({
    fila: numeroFila,
    id,
    nombre: texto(fila.denominacion),
    fila_original: primero.fila,
    categoria: 'duplicado',
    tipo: identico ? 'idéntico' : 'conflicto',
    accion: `Se conserva la fila seleccionada (${conservada.fila}).${notaArea}`,
  });
}

/**
 * Convierte el JSON del registro canario al esquema común.
 * Agrupa por numero_registro, elige una fila con ámbito aprobado y distingue
 * alternativas de actividad de duplicados exactos o conflictos de datos.
 */
export async function extraerCAN(contenido, opciones = {}) {
  let filas;
  try {
    filas = JSON.parse(String(contenido).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('El archivo JSON de Canarias no tiene sintaxis válida.');
  }
  if (!Array.isArray(filas) || filas.length === 0) {
    throw new Error('El archivo JSON de Canarias debe contener una lista no vacía.');
  }

  const {
    geocodificar = false,
    exigirGeolocalizacion = geocodificar,
    geocodificador: geocodificadorDado = null,
    rutaCache = RUTA_CACHE,
  } = opciones;
  const usarGeocodificador = geocodificar || exigirGeolocalizacion;
  const geocodificador = geocodificadorDado ?? (usarGeocodificador
    ? await crearGeocodificador({ rutaCache, soloCache: !geocodificar })
    : null);

  try {
    const informe = informeInicial(filas.length);
    contarAusencias(filas, informe);
    const entidades = [];
    const vistos = new Map();
    const conAvisos = new Set();
    const conReparaciones = new Set();
    const selectedRows = selectRowsByRegistration(filas);
    const groupedRows = groupByRegistration(filas);
    const rowNumbers = new Map(
      filas.map((row, index) => [row, index + 1]),
    );

    for (const [indice, fila] of filas.entries()) {
      const numeroFila = indice + 1;
      if (!fila || typeof fila !== 'object' || Array.isArray(fila)) {
        informe.rechazados.push({
          fila: numeroFila, id: null, campo: null,
          categoria: 'formato', motivo: 'La fila no es un objeto JSON.',
        });
        continue;
      }

      const id = texto(fila.numero_registro);
      const nombre = texto(fila.denominacion);
      if (!id) {
        informe.rechazados.push({
          fila: numeroFila,
          id,
          campo: 'numero_registro',
          categoria: 'faltante',
          motivo: 'Falta el número de registro.',
        });
        continue;
      }

      const firma = firmaDe(fila);
      const firmaBase = firmaSinActividad(fila);
      const selectedRow = selectedRows.get(id);

      const selectedInfo = selectedRow
        ? {
            fila: rowNumbers.get(selectedRow),
            firma: firmaDe(selectedRow),
            datos: selectedRow,
          }
        : null;

      let registroVisto = vistos.get(id);

      if (!registroVisto) {
        const primero = {
          fila: numeroFila,
          firma,
          firmaBase,
          datos: fila,
        };

        registroVisto = {
          primero,
          firmas: new Map([[firma, primero]]),
        };

        vistos.set(id, registroVisto);
      } else {
        const primeraIgual = registroVisto.firmas.get(firma);

        if (primeraIgual) {
          registrarDuplicado(
            fila,
            numeroFila,
            id,
            primeraIgual,
            informe,
            selectedInfo ?? primeraIgual,
          );
          continue;
        }

        registroVisto.firmas.set(firma, {
          fila: numeroFila,
          firma,
          firmaBase,
          datos: fila,
        });

        if (registroVisto.primero.firmaBase !== firmaBase) {
          registrarDuplicado(
            fila,
            numeroFila,
            id,
            registroVisto.primero,
            informe,
            selectedInfo ?? registroVisto.primero,
          );
        }
      }

      if (selectedRow !== fila) {
        continue;
      }

      const activityRows = groupedRows.get(id) ?? [fila];

      const activityChoices = [...new Set(
        activityRows
          .map(row => {
            const area = texto(row.area_nombre);
            const subarea = texto(row.subarea_nombre);
            return [area, subarea].filter(Boolean).join('/');
          })
          .filter(Boolean),
      )];

      if (activityChoices.length > 1) {
        const mapping = mapIntoGlobal(fila);
        const selectedChoice = [
          texto(fila.area_nombre),
          texto(fila.subarea_nombre),
        ].filter(Boolean).join('/');

        informe.avisos.push({
          fila: numeroFila,
          id,
          campo: 'ambito',
          categoria: 'semantico',
          mensaje: mapping.ambito
            ? `Opciones de origen (${activityChoices.length}): ${activityChoices.join(' | ')}. Se seleccionó: ${selectedChoice} → ${mapping.ambito}.`
            : `Opciones de origen (${activityChoices.length}): ${activityChoices.join(' | ')}. Ninguna opción tiene correspondencia aprobada.`,
        });

        conAvisos.add(id);
      }

      if (!nombre) {
        informe.rechazados.push({
          fila: numeroFila, id, campo: 'denominacion',
          categoria: 'faltante', motivo: 'Falta la denominación.',
        });
        continue;
      }

      const reparados = [];
      const avisos = [];
      const localidad = municipioYProvincia(fila, numeroFila, informe, reparados, id);
      if (!localidad) continue;

      const areaNombre = texto(fila.area_nombre);
      const ambito = areaDe(fila);
      if (!ambito) {
        informe.rechazados.push({
          fila: numeroFila, id, campo: 'area_nombre',
          categoria: areaNombre ? 'semantico' : 'faltante',
          motivo: areaNombre
            ? `Área sin equivalencia aprobada: "${areaNombre}". La entidad no se carga.`
            : 'Área no informada. La entidad no se carga.',
        });
        continue;
      }

      const urlBruta = texto(fila.pagina_web);
      const url = urlBruta ? procesarUrl(urlBruta) : { estado: 'vacio', valor: null };
      if (url.estado === 'reparado') {
        reparados.push({
          fila: numeroFila, id, campo: 'pagina_web', categoria: 'formato',
          antes: urlBruta, despues: url.valor, motivo: 'URL normalizada.',
        });
      } else if (url.estado === 'conservado') {
        avisos.push({
          fila: numeroFila, id, campo: 'pagina_web', categoria: 'formato',
          mensaje: `No se puede validar como URL; se conserva el original "${url.valor}".`,
        });
      }

      const contacto = crearContacto(fila, numeroFila, avisos, reparados, id);
      const subarea = texto(fila.subarea_nombre);
      const descripcion = [
        areaNombre && `Área de origen: ${areaNombre}`,
        subarea && `Subárea de origen: ${subarea}`,
      ].filter(Boolean).join('. ') || null;

      const entidad = {
        cod_entidad: addCodeEntidad(fila),
        nombre,
        ambito,
        direccion: mapStreetAddress(fila),
        codigo_postal: null,
        longitud: null,
        latitud: null,
        altitud: null,
        descripcion,
        contacto,
        url: url.valor,
        en_localidad: localidad,
      };

      if (geocodificador) {
        const geo = await geocodificador.geocodificar(entidad);
        informe.geolocalizacion.push({
          id,
          consulta: geo.consulta ?? null,
          estado: geo.estado,
          motivo: geo.motivo ?? null,
          candidato: geo.candidato ?? null,
          desdeCache: Boolean(geo.desdeCache),
        });

        if (geo.estado !== 'ok') {
          informe.rechazados.push({
            fila: numeroFila, id,
            campo: 'codigo_postal,latitud,longitud,altitud',
            categoria: geo.motivo?.startsWith('Error de Selenium') ? 'servicio_externo' : 'semantico',
            motivo: geo.motivo ?? 'No se pudo resolver la geolocalización.',
          });
          continue;
        }

        for (const [campo, valor, motivo] of [
          ['codigo_postal', geo.codigo_postal, 'Código postal resuelto mediante CartoCiudad a partir de las coordenadas obtenidas por Selenium.'],
          ['latitud', geo.latitud, 'Coordenadas obtenidas por Selenium en coordenadas-gps.com y verificadas con CartoCiudad.'],
          ['longitud', geo.longitud, 'Coordenadas obtenidas por Selenium en coordenadas-gps.com y verificadas con CartoCiudad.'],
          ['altitud', geo.altitud, 'Altitud obtenida de Open-Meteo para las coordenadas verificadas (metros sobre el nivel del mar).'],
        ]) {
          entidad[campo] = valor;
          reparados.push({
            fila: numeroFila, id, campo, categoria: 'faltante',
            antes: null, despues: valor, motivo,
          });
        }
      }

      entidades.push(entidad);

      if (reparados.length) {
        informe.reparados.push(...reparados);
        conReparaciones.add(id);
      }
      if (avisos.length) {
        informe.avisos.push(...avisos);
        conAvisos.add(id);
      }
    }

    informe.resumen.cargados = entidades.length;
    informe.resumen.rechazados = informe.rechazados.length;
    informe.resumen.duplicados = informe.duplicados.length;
    informe.resumen.con_reparaciones = conReparaciones.size;
    informe.resumen.con_avisos = conAvisos.size;
    informe.resumen.geolocalizadas = entidades.filter(e =>
      e.codigo_postal !== null && e.latitud !== null && e.longitud !== null && e.altitud !== null,
    ).length;
    informe.resumen.sin_geolocalizacion = informe.geolocalizacion.filter(g => g.estado !== 'ok').length;
    informe.sin_dato_en_origen.codigo_postal = entidades.filter(e => !e.codigo_postal).length;
    informe.sin_dato_en_origen.longitud_latitud = entidades.filter(e => e.latitud === null || e.longitud === null).length;
    informe.sin_dato_en_origen.altitud = entidades.filter(e => e.altitud === null).length;
    informe.sin_dato_en_origen.correo_electronico = entidades.length;

    posiblesDuplicados(entidades, informe);
    contarPorCategoria(informe);
    return { entidades, informe };
  } finally {
    if (geocodificador && !geocodificadorDado) await geocodificador.cerrar();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argumentos = process.argv.slice(2);
  const geocodificar = argumentos.includes('--geocodificar');
  const exigir = geocodificar || argumentos.includes('--exigir-geolocalizacion');
  const [entrada = 'data/datos-abiertos-csv-segundo-trimestre26.json', destino] =
    argumentos.filter(arg => !arg.startsWith('--'));
  const directorioSalida = destino ?? fileURLToPath(new URL('./salida/', import.meta.url));
  try {
    const { entidades, informe } = await extraerCAN(fs.readFileSync(entrada, 'utf8'), { geocodificar, exigirGeolocalizacion: exigir });
    fs.mkdirSync(directorioSalida, { recursive: true });
    fs.writeFileSync(path.join(directorioSalida, 'entidades_CAN.json'), JSON.stringify(entidades, null, 2));
    fs.writeFileSync(path.join(directorioSalida, 'entidades_CAN.informe.json'), JSON.stringify(informe, null, 2));
    console.log(`Leídas ${informe.resumen.leidos}; cargadas ${informe.resumen.cargados}; rechazadas ${informe.resumen.rechazados}; duplicadas ${informe.resumen.duplicados}; geolocalizadas ${informe.resumen.geolocalizadas}.`);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
