/**
 * @fileoverview Extractor de entidades del Registro de Entidades de Canarias (CAN).
 * Convierte el JSON de datos abiertos al esquema común del proyecto, aplicando
 * deduplicación por número de registro, normalización de municipios/provincias,
 * mapeo determinista de ámbitos, limpieza de contacto/URL, geocodificación opcional
 * y generación de un informe detallado de calidad.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { contarPorCategoria, posiblesDuplicados } from '../../lib/informe.mjs';
import { procesarTelefonos, procesarUrl, SEPARADOR } from '../../lib/contacto.mjs';
import { crearGeocodificador } from './geocodificador.mjs';

/** Prefijo identificador de la fuente de datos de Canarias. */
export const PREFIJO_FUENTE = 'CAN';

/**
 * Genera el código único de entidad anteponiendo el prefijo territorial.
 *
 * @param {object} item - Fila cruda del JSON de origen.
 * @returns {string} Código con formato `CAN:<numero_registro>`.
 */
export const addCodeEntidad = item =>
  `${PREFIJO_FUENTE}:${item.numero_registro}`;

/**
 * Mapeo directo entre nombres de área del registro canario y ámbitos del esquema común.
 * @type {Readonly<Record<string, string>>}
 */
const AREA_POR_NOMBRE = Object.freeze({
  Discapacidad: 'DISCAPACIDAD',
  'Exclusión Social': 'INCLUSION_SOCIAL',
  'Tercera Edad': 'MAYORES',
  'Menores Y Juventud': 'INFANCIA_Y_JUVENTUD',
  Mujer: 'MUJER',
  Voluntariado: 'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  'Centros Ocupacionales': 'EMPLEO_E_INSERCION_LABORAL',
  Drogodependencia: 'SALUD_Y_ATENCION_SOCIOSANITARIA',
});

/**
 * Mapeo por pareja compuesta (`<area_nombre>\u0000<subarea_id>`) para áreas que
 * requieren desambiguación mediante subárea (p. ej. "Varios" y "Voluntariado").
 * Se usa el carácter nulo `\u0000` como separador seguro de clave compuesta.
 * @type {Readonly<Record<string, string[]>>}
 */
const AMBITO_POR_PAREJA = Object.freeze({
  'Varios\u0000A': ['CULTURA_Y_DESARROLLO_COMUNITARIO'],
  'Varios\u0000B': ['EMPLEO_E_INSERCION_LABORAL'],
  'Varios\u0000D': ['MIGRACION'],
  'Varios\u0000E': ['CULTURA_Y_DESARROLLO_COMUNITARIO'],
  'Varios\u0000H': ['SALUD_Y_ATENCION_SOCIOSANITARIA'],
  'Voluntariado\u00003': ['VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA', 'SALUD_Y_ATENCION_SOCIOSANITARIA'],
  'Voluntariado\u00004': ['VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA', 'EDUCACION_Y_FORMACION', 'CULTURA_Y_DESARROLLO_COMUNITARIO'],
});

/**
 * Códigos INE de las dos provincias de Canarias y sus nombres oficiales.
 * @type {Readonly<Record<string, string>>}
 */
const PROVINCIAS_CANARIAS = Object.freeze({
  '35': 'Las Palmas',
  '38': 'Santa Cruz de Tenerife',
});

/**
 * Normaliza una cadena para comparaciones insensibles a mayúsculas, tildes y espacios.
 * - `[\u0300-\u036f]`: elimina diacríticos tras la descomposición NFD.
 * - `\s+`: colapsa secuencias de espacios en un único espacio.
 *
 * @param {unknown} texto - Valor a normalizar.
 * @returns {string} Cadena normalizada en minúsculas.
 */
const normalizarClave = texto => String(texto ?? '')
  .trim()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\s+/g, ' ');

/**
 * Limpia un valor textual de origen, colapsando espacios y descartando
 * valores vacíos o el marcador `_u` (usado en el origen para indicar "sin dato").
 *
 * @param {unknown} valor - Valor crudo de un campo.
 * @returns {string|null} Texto limpio o `null` si está ausente o es marcador `_u`.
 */
const texto = valor => {
  if (valor === null || valor === undefined) return null;
  const limpio = String(valor).replace(/\s+/g, ' ').trim();
  // `/^_u$/i` detecta el marcador de ausencia de dato del portal canario.
  return !limpio || /^_u$/i.test(limpio) ? null : limpio;
};

/**
 * Comprueba si un valor corresponde al marcador explícito de ausencia `_u`.
 *
 * @param {unknown} valor - Valor a evaluar.
 * @returns {boolean} `true` si es la cadena `_u` (ignorando mayúsculas y espacios).
 */
const marcador = valor => typeof valor === 'string' && /^_u$/i.test(valor.trim());

/**
 * Genera una firma JSON determinista de una fila ordenando alfabéticamente sus claves
 * para detectar duplicados exactos independientemente del orden de propiedades.
 *
 * @param {Record<string, unknown>} fila - Objeto fila del JSON de origen.
 * @returns {string} Representación JSON canónica de la fila completa.
 */
const firmaDe = fila => JSON.stringify(
  Object.fromEntries(Object.entries(fila).sort(([a], [b]) => a.localeCompare(b))),
);

/** Campos que describen la actividad/área de la entidad y pueden variar entre filas de un mismo registro. */
const CAMPOS_ACTIVIDAD = new Set([
  'area_id',
  'area_nombre',
  'subarea_id',
  'subarea_nombre',
]);

/**
 * Genera una firma JSON de la fila excluyendo los campos de actividad (`CAMPOS_ACTIVIDAD`).
 * Permite distinguir entre filas de un mismo registro que solo añaden otra actividad
 * frente a filas con datos de entidad conflictivos.
 *
 * @param {Record<string, unknown>} fila - Objeto fila del JSON de origen.
 * @returns {string} Representación JSON canónica sin campos de actividad.
 */
const firmaSinActividad = fila => JSON.stringify(
  Object.fromEntries(
    Object.entries(fila)
      .filter(([campo]) => !CAMPOS_ACTIVIDAD.has(campo))
      .sort(([a], [b]) => a.localeCompare(b)),
  ),
);

/**
 * Construye la dirección postal completa concatenando tipo de vía, nombre de vía,
 * número y complemento, evitando duplicaciones redundantes (p. ej. si el nombre de la vía
 * ya incluye el tipo o el número).
 *
 * @param {Record<string, unknown>} fila - Fila del registro canario.
 * @returns {string|null} Dirección formateada o `null` si no hay ningún componente válido.
 */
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

/**
 * Procesa y normaliza los campos `telefono_1` y `telefono_2` de una fila,
 * registrando reparaciones y avisos de formato en los arreglos proporcionados.
 *
 * @param {Record<string, unknown>} fila - Fila de origen.
 * @param {number} numeroFila - Número de fila (base 1) para trazabilidad en el informe.
 * @param {Array<object>} avisos - Lista acumuladora de avisos de la entidad.
 * @param {Array<object>} reparados - Lista acumuladora de reparaciones de la entidad.
 * @param {string} id - Número de registro de la entidad.
 * @returns {string|null} Teléfonos válidos deduplicados y unidos por `SEPARADOR`, o `null`.
 */
function crearContacto(fila, numeroFila, avisos, reparados, id) {
  const contactos = [];
  for (const campo of ['telefono_1', 'telefono_2']) {
    const bruto = texto(fila[campo]);
    if (!bruto) continue;

    // Convierte el prefijo español `(34)` al estándar internacional `+34` antes de validar.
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

/**
 * Crea la estructura base del informe de extracción para Canarias.
 *
 * @param {number} leidos - Total de registros leídos del JSON de entrada.
 * @returns {object} Objeto informe inicializado con contadores en cero y listas vacías.
 */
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

/**
 * Contabiliza en el informe los campos con marcador `_u`, campos opcionales vacíos
 * y casos donde la isla no aplica por tratarse de entidades fuera de Canarias.
 *
 * @param {Array<Record<string, unknown>>} filas - Filas leídas del JSON.
 * @param {object} informe - Objeto informe a mutar.
 */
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

/**
 * Mapea una fila del registro canario a su ámbito global principal.
 *
 * @param {Record<string, unknown>} fila - Fila de origen.
 * @returns {{ ambito: string|null, aviso: string|null }} Ámbito asignado (o `null`) y aviso descriptivo si no hay equivalencia.
 */
export const mapIntoGlobal = fila => {
  const area = texto(fila.area_nombre);
  const subareaId = texto(fila.subarea_id);

  if (!area) {
    return { ambito: null, aviso: 'Área no informada; se conserva ambito = null.' };
  }
  const ambitos = ambitosDe(fila);
  const ambito = ambitos[0] ?? null;
  return {
    ambito,
    aviso: ambito ? null : `Área "${area}"${area === 'Varios' ? ` con subárea ${subareaId ?? 'sin informar'}` : ''} sin equivalencia aprobada; se conserva ambito = null.`,
  };
};

/**
 * Devuelve todos los ámbitos globales aplicables a una fila según `area_nombre` y `subarea_id`.
 *
 * @param {Record<string, unknown>} fila - Fila de origen.
 * @returns {string[]} Lista de códigos de ámbito del esquema común (puede estar vacía).
 */
export const ambitosDe = fila => {
  const area = texto(fila.area_nombre);
  const subareaId = texto(fila.subarea_id);
  if (!area) return [];
  if (area === 'Varios') return [...(AMBITO_POR_PAREJA[`Varios\u0000${subareaId ?? ''}`] ?? [])];
  if (area === 'Voluntariado') return [...(AMBITO_POR_PAREJA[`Voluntariado\u0000${subareaId ?? ''}`] ?? [AREA_POR_NOMBRE[area]])];
  return AREA_POR_NOMBRE[area] ? [AREA_POR_NOMBRE[area]] : [];
};

/**
 * Agrupa las filas del JSON de entrada por su `numero_registro` normalizado.
 *
 * @param {Array<Record<string, unknown>>} data - Filas del JSON.
 * @returns {Map<string|null, Array<Record<string, unknown>>>} Mapa de número de registro a lista de filas.
 */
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

/**
 * Selecciona la primera fila dentro de un grupo que disponga de un ámbito global aprobado.
 *
 * @param {Array<Record<string, unknown>>} rows - Filas pertenecientes al mismo registro.
 * @returns {Record<string, unknown>|undefined} Primera fila mapeable o `undefined`.
 */
export const chooseArea = rows =>
  rows.find(row => mapIntoGlobal(row).ambito !== null);

/**
 * Selecciona una única fila representativa por cada `numero_registro` válido,
 * priorizando aquella con un ámbito aprobado y recurriendo a la primera fila en caso contrario.
 *
 * @param {Array<Record<string, unknown>>} data - Filas del JSON.
 * @returns {Map<string, Record<string, unknown>>} Mapa de `numero_registro` a fila seleccionada.
 */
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

/**
 * Correspondencia entre siglas de isla canaria y su código provincial INE (`35` o `38`).
 * @type {Readonly<Record<string, string>>}
 */
const PROVINCIA_POR_ISLA = Object.freeze({
  GC: '35', LZ: '35', FT: '35',
  TF: '38', LP: '38', LG: '38', EH: '38',
});

/**
 * Normaliza el nombre de un municipio eliminando tildes y cualquier carácter no alfanumérico
 * para emparejar nombres y alias de forma robusta.
 *
 * @param {unknown} valor - Nombre o alias del municipio.
 * @returns {string} Clave en mayúsculas sin espacios ni signos.
 */
const normalizarMunicipio = valor => String(valor ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, '');

/**
 * Parsea una línea CSV respetando campos entrecomillados y comillas dobles escapadas (`""`).
 *
 * @param {string} linea - Línea individual de texto CSV.
 * @returns {string[]} Lista de valores de columna extraídos.
 */
function parsearLineaCsv(linea) {
  const columnas = [];
  let campo = '';
  let entreComillas = false;
  for (let i = 0; i < linea.length; i++) {
    const caracter = linea[i];
    if (caracter === '"') {
      if (entreComillas && linea[i + 1] === '"') { campo += '"'; i++; }
      else entreComillas = !entreComillas;
    } else if (caracter === ',' && !entreComillas) {
      columnas.push(campo); campo = '';
    } else campo += caracter;
  }
  columnas.push(campo);
  return columnas;
}

/**
 * Carga la tabla de referencia de municipios canarios (`municipios_can.csv`) y construye
 * índices de búsqueda por código INE y por nombre/alias normalizado.
 * Si un alias colisiona entre dos códigos distintos, se marca como `null` para evitar falsos positivos.
 *
 * @param {string} [ruta] - Ruta al archivo CSV de municipios.
 * @returns {{ porNombre: Map<string, object|null>, porCodigo: Map<string, object> }} Índices de consulta.
 */
function cargarIndiceMunicipios(ruta = path.join(path.dirname(fileURLToPath(import.meta.url)), 'municipios_can.csv')) {
  // Elimina el BOM UTF-8 (`\uFEFF`) si está presente y divide por saltos de línea CRLF/LF.
  const lineas = fs.readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const cabeceras = parsearLineaCsv(lineas.shift() ?? '').map(c => c.trim());
  const indice = nombre => cabeceras.indexOf(nombre);
  const porNombre = new Map();
  const porCodigo = new Map();
  for (const linea of lineas) {
    if (!linea.trim()) continue;
    const columnas = parsearLineaCsv(linea);
    const codigo = (columnas[indice('codigo_ine')] ?? '').trim();
    const nombre = (columnas[indice('nombre')] ?? '').trim();
    const provincia = (columnas[indice('provincia_codigo')] ?? '').trim();
    // Valida código INE de 5 dígitos, nombre, provincia canaria y coherencia de prefijo.
    if (!/^\d{5}$/.test(codigo) || !nombre || !PROVINCIAS_CANARIAS[provincia] || codigo.slice(0, 2) !== provincia) continue;
    const entrada = { codigo, nombre, provincia };
    porCodigo.set(codigo, entrada);
    const aliasTexto = columnas[indice('alias')] ?? '';
    for (const variante of [nombre, ...aliasTexto.split(',').map(a => a.trim()).filter(Boolean)]) {
      const clave = normalizarMunicipio(variante);
      if (!clave) continue;
      const anterior = porNombre.get(clave);
      porNombre.set(clave, anterior && anterior.codigo !== codigo ? null : entrada);
    }
  }
  return { porNombre, porCodigo };
}

/**
 * Valida, repara y normaliza los datos de municipio y provincia de una fila.
 * - Intenta recuperar provincias desconocidas (`99`, `_u`, `Desconocida`) a partir del prefijo del código municipal.
 * - Rechaza códigos o nombres faltantes o inválidos.
 * - Si existe `indiceMunicipios`, normaliza código, nombre y provincia contra el catálogo oficial INE
 *   y avisa si la isla declarada contradice la provincia del municipio.
 *
 * @param {Record<string, unknown>} fila - Fila de origen.
 * @param {number} numeroFila - Número de fila (base 1).
 * @param {object} informe - Informe de extracción donde registrar rechazos y avisos.
 * @param {Array<object>} reparados - Lista acumuladora de reparaciones de la fila.
 * @param {string} id - Número de registro de la entidad.
 * @param {{ porNombre: Map<string, object|null>, porCodigo: Map<string, object> }|null} [indiceMunicipios=null] - Índice de municipios de referencia.
 * @returns {{ codigo: string, nombre: string, en_provincia: { codigo: string, nombre: string } }|null} Objeto localidad o `null` si se rechaza.
 */
function municipioYProvincia(fila, numeroFila, informe, reparados, id, indiceMunicipios = null) {
  let codigoLocalidad = texto(fila.direccion_municipio_id);
  const nombreLocalidad = texto(fila.direccion_municipio_nombre);
  let codigoProvincia = texto(fila.direccion_provincia_id);
  let nombreProvincia = texto(fila.direccion_provincia_nombre);

  // Detecta si la provincia es el código comodín `99`, el marcador `_u` o "Desconocida".
  const provinciaNoFiable = !codigoProvincia || codigoProvincia === '99' ||
    /^(_u|desconocida)$/i.test(String(nombreProvincia ?? '').trim());
  if ((provinciaNoFiable || !nombreProvincia) && codigoLocalidad) {
    const prefijo = codigoLocalidad.slice(0, 2);
    if (PROVINCIAS_CANARIAS[prefijo]) {
      const antes = `${fila.direccion_provincia_id ?? ''} ${fila.direccion_provincia_nombre ?? ''}`.trim();
      codigoProvincia = prefijo;
      nombreProvincia = PROVINCIAS_CANARIAS[prefijo];
      reparados.push({
        fila: numeroFila, id, campo: 'direccion_provincia_id/nombre',
        categoria: 'semantico',
        antes,
        despues: `${codigoProvincia} ${nombreProvincia}`,
        motivo: provinciaNoFiable
          ? 'Provincia desconocida o marcador; recuperada del prefijo municipal canario.'
          : 'Nombre de provincia ausente; recuperado del prefijo municipal canario.',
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
  // Comprueba formato estricto INE (5 dígitos municipio, 2 dígitos provincia) y descarta comodines.
  if (!/^\d{5}$/.test(codigoLocalidad) || !/^\d{2}$/.test(codigoProvincia) ||
    codigoLocalidad === '99999' || codigoProvincia === '99' ||
    /^desconocida$/i.test(nombreLocalidad) || /^desconocida$/i.test(nombreProvincia)) {
    informe.rechazados.push({
      fila: numeroFila, id, campo: 'direccion_municipio_id/provincia_id',
      categoria: 'semantico',
      motivo: `El código municipal "${codigoLocalidad}" o la provincia "${codigoProvincia}" no es válido.`,
    });
    return null;
  }

  if (indiceMunicipios) {
    const porNombre = indiceMunicipios.porNombre.get(normalizarMunicipio(nombreLocalidad));
    const porCodigo = indiceMunicipios.porCodigo.get(codigoLocalidad);
    const oficial = porNombre || porCodigo;
    if (oficial) {
      if (codigoLocalidad !== oficial.codigo) {
        reparados.push({
          fila: numeroFila, id, campo: 'direccion_municipio_id', categoria: 'semantico',
          antes: codigoLocalidad, despues: oficial.codigo,
          motivo: `Codigo municipal normalizado segun el municipio de referencia "${oficial.nombre}".`,
        });
      }
      if (normalizarMunicipio(nombreLocalidad) !== normalizarMunicipio(oficial.nombre)) {
        reparados.push({
          fila: numeroFila, id, campo: 'direccion_municipio_nombre', categoria: 'semantico',
          antes: nombreLocalidad, despues: oficial.nombre,
          motivo: 'Nombre del municipio normalizado al nombre oficial de la tabla de referencia.',
        });
      }
      if (codigoProvincia !== oficial.provincia || nombreProvincia !== PROVINCIAS_CANARIAS[oficial.provincia]) {
        reparados.push({
          fila: numeroFila, id, campo: 'direccion_provincia_id/nombre', categoria: 'semantico',
          antes: `${codigoProvincia} ${nombreProvincia}`,
          despues: `${oficial.provincia} ${PROVINCIAS_CANARIAS[oficial.provincia]}`,
          motivo: 'Provincia normalizada segun el municipio oficial de referencia.',
        });
      }
      const islaId = texto(fila.direccion_isla_id)?.toUpperCase() ?? '';
      const provinciaIsla = PROVINCIA_POR_ISLA[islaId];
      if (provinciaIsla && provinciaIsla !== oficial.provincia) {
        informe.avisos.push({
          fila: numeroFila, id, campo: 'direccion_isla_id', categoria: 'semantico',
          mensaje: `La isla de origen (${islaId}) no corresponde a la provincia del municipio oficial (${PROVINCIAS_CANARIAS[oficial.provincia]}).`,
        });
      }
      codigoLocalidad = oficial.codigo;
      codigoProvincia = oficial.provincia;
      nombreProvincia = PROVINCIAS_CANARIAS[oficial.provincia];
      return {
        codigo: codigoLocalidad,
        nombre: oficial.nombre,
        en_provincia: { codigo: codigoProvincia, nombre: nombreProvincia },
      };
    }
  }

  return {
    codigo: codigoLocalidad,
    nombre: nombreLocalidad,
    en_provincia: { codigo: codigoProvincia, nombre: nombreProvincia },
  };
}

/**
 * Registra en el informe un duplicado detectado (idéntico o con conflicto de datos)
 * respecto a la primera aparición del mismo `numero_registro`.
 *
 * @param {Record<string, unknown>} fila - Fila duplicada actual.
 * @param {number} numeroFila - Número de fila actual (base 1).
 * @param {string} id - Número de registro compartido.
 * @param {{ fila: number, firma: string, datos: Record<string, unknown> }} primero - Primera fila vista para el registro.
 * @param {object} informe - Informe de extracción.
 * @param {{ fila: number, firma: string, datos: Record<string, unknown> }} [conservada=primero] - Fila seleccionada que finalmente se conserva.
 */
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
 * Agrupa por `numero_registro`, elige una fila con ámbito aprobado y distingue
 * alternativas de actividad de duplicados exactos o conflictos de datos.
 *
 * @param {string|Array<Record<string, unknown>>} contenido - Contenido JSON en texto o arreglo ya parseado.
 * @param {object} [opciones={}] - Opciones de ejecución.
 * @param {boolean} [opciones.geocodificar=false] - Si `true`, intenta completar CP y coordenadas faltantes.
 * @param {boolean} [opciones.exigirGeolocalizacion=geocodificar] - Si `true`, activa el geocodificador para exigir coordenadas/CP.
 * @param {boolean} [opciones.headless=true] - Ejecuta el navegador Selenium en modo headless.
 * @param {object|null} [opciones.geocodificador=null] - Instancia inyectada de geocodificador (útil para pruebas).
 * @returns {Promise<{ entidades: Array<object>, informe: object }>} Entidades válidas normalizadas e informe completo.
 * @throws {Error} Si el JSON tiene sintaxis inválida o no es una lista no vacía.
 */
export async function extraerCAN(contenido, opciones = {}) {
  let filas;
  if (Array.isArray(contenido)) {
    filas = contenido;
  } else {
    try {
      filas = JSON.parse(String(contenido).replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('El archivo JSON de Canarias no tiene sintaxis válida.');
    }
  }
  if (!Array.isArray(filas) || filas.length === 0) {
    throw new Error('El archivo JSON de Canarias debe contener una lista no vacía.');
  }

  const {
    geocodificar = false,
    exigirGeolocalizacion = geocodificar,
    headless = true,
    geocodificador: geocodificadorDado = null,
  } = opciones;
  const usarGeocodificador = geocodificar || exigirGeolocalizacion;
  const geocodificador = geocodificadorDado ?? (usarGeocodificador
    ? await crearGeocodificador({ territorio: 'CAN', headless })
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

    const indiceMunicipios = cargarIndiceMunicipios();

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
      const nombreOrigen = texto(fila.denominacion);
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

      // Se verifica primero si el registro ya fue visto para clasificar duplicados idénticos vs conflictos.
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

      // Solo se procesa y emite una entidad por cada fila elegida como representativa del registro.
      if (selectedRow !== fila) {
        continue;
      }

      const activityRows = groupedRows.get(id) ?? [fila];

      const activityChoices = [...new Set(
        activityRows
          .map(row => {
            const area = texto(row.area_nombre);
            const subareaId = texto(row.subarea_id);
            const subarea = texto(row.subarea_nombre);
            return [area, subareaId && `(${subareaId})`, subarea].filter(Boolean).join(' ');
          })
          .filter(Boolean),
      )];

      if (activityChoices.length > 1) {
        const mapping = mapIntoGlobal(fila);

        informe.avisos.push({
          fila: numeroFila,
          id,
          campo: 'ambito',
          categoria: 'semantico',
          mensaje: mapping.ambito
            ? `Opciones de origen (${activityChoices.length}): ${activityChoices.join(' | ')}. Ámbitos que corresponden a sus parejas exactas: ${[...new Set(activityRows.flatMap(ambitosDe))].join(', ') || mapping.ambito}. En el campo global se guarda ${mapping.ambito}.`
            : `Opciones de origen (${activityChoices.length}): ${activityChoices.join(' | ')}. Ninguna opción tiene correspondencia aprobada.`,
        });

        conAvisos.add(id);
      }

      if (!nombreOrigen) {
        informe.rechazados.push({
          fila: numeroFila, id, campo: 'denominacion', categoria: 'faltante',
          motivo: 'Falta la denominación; el nombre es obligatorio para la búsqueda.',
        });
        continue;
      }
      const nombre = nombreOrigen;

      const reparados = [];
      const avisos = [];
      const localidad = municipioYProvincia(fila, numeroFila, informe, reparados, id, indiceMunicipios);
      if (!localidad) continue;

      const areaNombre = texto(fila.area_nombre);
      const mapeoAmbito = mapIntoGlobal(fila);
      const ambito = mapeoAmbito.ambito;
      if (!ambito) {
        const detalle = areaNombre
          ? `Área "${areaNombre}"${areaNombre === 'Varios' ? ` con subárea ${texto(fila.subarea_id) ?? 'sin informar'}` : ''} sin equivalencia aprobada.`
          : 'Área no informada.';
        informe.rechazados.push({
          fila: numeroFila, id, campo: 'area_nombre/subarea_nombre',
          categoria: areaNombre ? 'semantico' : 'faltante',
          motivo: `${detalle} No existe una regla determinista para esta combinación.`,
        });
        continue;
      }

      const direccion = mapStreetAddress(fila);
      if (!direccion) {
        informe.rechazados.push({
          fila: numeroFila, id, campo: 'direccion', categoria: 'faltante',
          motivo: 'Falta la dirección; es un criterio obligatorio de búsqueda.',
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
      const ambitosRegistro = [...new Set(activityRows.flatMap(ambitosDe))];
      const detallesActividad = [...new Set(activityRows.map(row => {
        const area = texto(row.area_nombre);
        const subareaId = texto(row.subarea_id);
        const nombreSubarea = texto(row.subarea_nombre);
        return [area, subareaId && `(${subareaId})`, nombreSubarea].filter(Boolean).join(' ');
      }).filter(Boolean))];
      const descripcion = [
        areaNombre && `Área de origen: ${areaNombre}`,
        subarea && `Subárea de origen: ${subarea}`,
        detallesActividad.length > 1 && `Actividades de origen: ${detallesActividad.join(' | ')}`,
        ambitosRegistro.length > 1 && `Ámbitos aplicables según reglas: ${ambitosRegistro.join(', ')}`,
      ].filter(Boolean).join('. ') || null;

      // Valida código postal (5 dígitos) y rangos geográficos de latitud/longitud si vienen en origen.
      const cpOrigen = texto(fila.codigo_postal);
      const codigoPostalInicial = cpOrigen && /^\d{5}$/.test(cpOrigen) ? cpOrigen : null;
      const latNum = fila.latitud !== undefined && fila.latitud !== null && fila.latitud !== '' ? Number(fila.latitud) : null;
      const lonNum = fila.longitud !== undefined && fila.longitud !== null && fila.longitud !== '' ? Number(fila.longitud) : null;
      const latitudInicial = Number.isFinite(latNum) && latNum >= -90 && latNum <= 90 ? latNum : null;
      const longitudInicial = Number.isFinite(lonNum) && lonNum >= -180 && lonNum <= 180 ? lonNum : null;

      const entidad = {
        cod_entidad: addCodeEntidad(fila),
        nombre,
        ambito,
        direccion,
        codigo_postal: codigoPostalInicial,
        longitud: longitudInicial,
        latitud: latitudInicial,
        descripcion,
        contacto,
        url: url.valor,
        en_localidad: localidad,
      };

      // Si falta CP o coordenadas y la geocodificación está habilitada, consulta el servicio externo.
      if (geocodificador && (!entidad.codigo_postal || entidad.latitud === null || entidad.longitud === null)) {
        console.log(`[GEOCODIFICACIÓN] Fila ${numeroFila}/${filas.length}: buscando ${id} — ${nombre}`);
        const geo = await geocodificador.geocodificar(entidad);
        if (geo.latitud != null && geo.longitud != null) {
          console.log(`[GEOCODIFICACIÓN] ${id}: coordenadas obtenidas${geo.codigo_postal ? `; CP ${geo.codigo_postal}` : '; sin CP válido'}.`);
        } else {
          console.log(`[GEOCODIFICACIÓN] ${id}: sin resultado${geo.motivo ? ` — ${geo.motivo}` : '.'}`);
        }
        informe.geolocalizacion.push({
          id,
          consulta: geo.consulta ?? null,
          estado: geo.estado,
          motivo: geo.motivo ?? null,
          candidato: geo.candidato ?? null,
        });

        for (const [campo, valor, motivo] of [
          ['codigo_postal', geo.codigo_postal, 'Código postal resuelto mediante Selenium en coordenadas-gps.com a partir de las coordenadas.'],
          ['latitud', geo.latitud, 'Coordenadas obtenidas por Selenium en coordenadas-gps.com.'],
          ['longitud', geo.longitud, 'Coordenadas obtenidas por Selenium en coordenadas-gps.com.'],
        ]) {
          if (valor !== null && valor !== undefined) {
            entidad[campo] = valor;
            reparados.push({
            fila: numeroFila, id, campo, categoria: 'faltante',
            antes: null, despues: valor, motivo,
            });
          }
        }
        if (geo.estado !== 'ok' || !geo.codigo_postal) {
          avisos.push({
            fila: numeroFila, id, campo: 'codigo_postal,latitud,longitud', categoria: 'servicio_externo',
            mensaje: geo.motivo ?? 'No se pudo completar toda la geolocalización; se rechazará el registro si falta un criterio obligatorio.',
          });
        }
      }

      // Comprobación final de todos los criterios obligatorios del esquema común antes de aceptar la entidad.
      const faltantes = [
        !entidad.cod_entidad && ['cod_entidad', 'Falta el código de entidad.'],
        !entidad.nombre && ['nombre', 'Falta el nombre de la entidad.'],
        !entidad.direccion && ['direccion', 'Falta la dirección.'],
        !/^\d{5}$/.test(String(entidad.codigo_postal ?? '')) && ['codigo_postal', 'No se obtuvo un código postal válido.'],
        !Number.isFinite(entidad.latitud) && ['latitud', 'No se obtuvo una latitud válida.'],
        !Number.isFinite(entidad.longitud) && ['longitud', 'No se obtuvo una longitud válida.'],
        entidad.en_localidad.codigo.slice(0, 2) !== entidad.en_localidad.en_provincia.codigo && [
          'direccion_municipio_id/provincia_id',
          `El código municipal "${entidad.en_localidad.codigo}" no corresponde a la provincia "${entidad.en_localidad.en_provincia.codigo}".`,
        ],
      ].filter(Boolean);
      if (faltantes.length) {
        informe.rechazados.push({
          fila: numeroFila, id,
          campo: faltantes.map(([campo]) => campo).join(', '),
          categoria: 'faltante',
          motivo: faltantes.map(([, motivo]) => motivo).join(' '),
        });
        if (reparados.length) {
          informe.reparados.push(...reparados);
          conReparaciones.add(id);
        }
        if (avisos.length) {
          informe.avisos.push(...avisos);
          conAvisos.add(id);
        }
        continue;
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
      e.codigo_postal !== null && e.latitud !== null && e.longitud !== null,
    ).length;
    informe.resumen.sin_geolocalizacion = entidades.filter(e =>
      e.codigo_postal === null || e.latitud === null || e.longitud === null,
    ).length;
    informe.sin_dato_en_origen.codigo_postal = entidades.filter(e => !e.codigo_postal).length;
    informe.sin_dato_en_origen.longitud_latitud = entidades.filter(e => e.latitud === null || e.longitud === null).length;
    informe.sin_dato_en_origen.correo_electronico = entidades.length;

    posiblesDuplicados(entidades, informe);
    contarPorCategoria(informe);
    return { entidades, informe };
  } finally {
    if (geocodificador && !geocodificadorDado) await geocodificador.cerrar();
  }
}

// Punto de entrada CLI: permite ejecutar `node extractor.mjs [--geocodificar] [--exigir-geolocalizacion] [entrada] [destino]`.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argumentos = process.argv.slice(2);
  const geocodificar = argumentos.includes('--geocodificar');
  const exigir = geocodificar || argumentos.includes('--exigir-geolocalizacion');
  const raizProyecto = fileURLToPath(new URL('../../', import.meta.url));
  const [entrada = path.join(raizProyecto, 'data/input/datos-abiertos-csv-segundo-trimestre26.json'), destino] =
    argumentos.filter(arg => !arg.startsWith('--'));
  const directorioSalida = destino ?? path.join(raizProyecto, 'data/output/canarias');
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
