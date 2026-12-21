
/**
 * @fileoverview Extractor de la Comunitat Valenciana (CV): transforma datos de centros
 * desde CSV o registros de wrapper al formato JSON del esquema global común.
 *
 * Formato de salida (diagrama "Esquema global"): Entidad -> Localidad -> Provincia.
 *
 * Uso como módulo:
 *   import { extraerCV } from './extractor.mjs';
 *   const { entidades, informe } = await extraerCV(textoCsv);
 *
 * Uso desde consola:
 *   node extractor.mjs entrada.csv [salida.json]
 *
 * Política de errores:
 *   - Se informa de los registros erróneos (rechazados).
 *   - Se reparan los datos cuando es posible.
 *   - Se informa de los datos que no se pueden obtener de servicios externos.
 *   - Los fallos de Selenium no provocan el rechazo de registros por sí mismos.
 *
 * Código postal:
 *   Se obtiene mediante geocodificación inversa con Selenium en coordenadas-gps.com.
 *   Las coordenadas UTM EPSG:25830 se convierten a WGS84 EPSG:4326.
 *   El código INE identifica el municipio, no el código postal.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  procesarEmails,
  procesarTelefonos,
  SEPARADOR
} from '../../lib/contacto.mjs';
import {
  contarPorCategoria,
  posiblesDuplicados
} from '../../lib/informe.mjs';
import {
  crearBuscadorCoordenadas,
  coordenadasValidasEspana,
  crearGeocodificador,
} from '../canarias/geocodificador.mjs';

/**
 * Prefijo identificador de la fuente de datos para construir `cod_entidad` (`CV:<id>`).
 * @constant {string}
 */
export const PREFIJO_FUENTE = 'CV';

/**
 * Mapa inmutable de códigos INE de provincia (2 primeros dígitos del código de municipio)
 * a su denominación oficial bilingüe en la Comunitat Valenciana.
 * @constant {Readonly<Record<string, string>>}
 */
export const PROVINCIAS = Object.freeze({
  '03': 'Alacant/Alicante',
  '12': 'Castelló/Castellón',
  '46': 'València/Valencia',
});

/**
 * Correspondencia normalizada entre la columna `sector` del CSV de origen
 * y los valores del enum `Ambito` definido en el esquema global.
 * @constant {Readonly<Record<string, string>>}
 */
const AMBITO_POR_SECTOR = Object.freeze({
  'personas mayores': 'MAYORES',
  'personas con discapacidad': 'DISCAPACIDAD',
  'personas con enfermedad mental': 'SALUD_MENTAL',
  'poblacion en general y colectivos socialmente desfavorecidos':
    'INCLUSION_SOCIAL',
  'personas migrantes': 'MIGRACION',
  infancia: 'INFANCIA_Y_JUVENTUD',
  mujeres: 'MUJER',
});

/**
 * Lista de nombres de columna cuya presencia en la cabecera de entrada es imprescindible.
 * @constant {string[]}
 */
const COLUMNAS_OBLIGATORIAS = [
  'WKT',
  'id',
  'tipo_centro',
  'nombre',
  'domici',
  'cod_ine_mun',
  'provincia',
  'municipio',
  'sector',
  'email',
  'telefono',
  'x_25830',
  'y_25830',
];

/**
 * Límite oeste (X mínimo) en coordenadas UTM 30N (EPSG:25830) con margen para la Comunitat Valenciana.
 * @constant {number}
 */
const UTM_MIN_X = 600000;
/**
 * Límite este (X máximo) en coordenadas UTM 30N (EPSG:25830) con margen para la Comunitat Valenciana.
 * @constant {number}
 */
const UTM_MAX_X = 850000;
/**
 * Límite sur (Y mínimo) en coordenadas UTM 30N (EPSG:25830) con margen para la Comunitat Valenciana.
 * @constant {number}
 */
const UTM_MIN_Y = 4150000;
/**
 * Límite norte (Y máximo) en coordenadas UTM 30N (EPSG:25830) con margen para la Comunitat Valenciana.
 * @constant {number}
 */
const UTM_MAX_Y = 4560000;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/**
 * Normaliza un texto para comparaciones insensibles a mayúsculas, tildes y espacios múltiples.
 *
 * Expresiones regulares aplicadas:
 * - `/[\u0300-\u036f]/g`: elimina las marcas diacríticas combinadas tras descomponer en NFD.
 * - `/\s+/g`: colapsa cualquier secuencia de espacios/saltos en un único espacio.
 *
 * @param {*} texto Valor de entrada a normalizar.
 * @returns {string} Clave normalizada en minúsculas y sin diacríticos.
 */
const clave = texto =>
  String(texto ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');

/**
 * Limpia un valor textual colapsando espacios internos (`/\s+/g`) y recortando extremos.
 *
 * @param {*} texto Valor de entrada a limpiar.
 * @returns {string|null} Texto limpio o `null` si resulta vacío.
 */
const limpiar = texto => {
  const valor = String(texto ?? '').replace(/\s+/g, ' ').trim();
  return valor === '' ? null : valor;
};

/**
 * Parsea un texto CSV respetando comas, comillas escapadas (`""`), saltos de línea
 * dentro de campos entrecomillados y eliminación de marca BOM inicial.
 *
 * @param {string} texto Contenido completo del archivo CSV.
 * @returns {string[][]} Matriz de filas y columnas (excluyendo filas completamente vacías).
 * @throws {Error} Si el CSV termina con comillas sin cerrar.
 */
export function parseCsv(texto) {
  // `/^\uFEFF/`: elimina el carácter BOM (Byte Order Mark) UTF-8 al inicio del texto si existe.
  texto = String(texto).replace(/^\uFEFF/, '');

  const filas = [];
  let fila = [];
  let campo = '';
  let entreComillas = false;

  // Cierra el campo actual y lo añade a la fila en curso.
  const cerrarCampo = () => {
    fila.push(campo);
    campo = '';
  };

  // Cierra la fila actual y la guarda solo si contiene algún valor no vacío.
  const cerrarFila = () => {
    cerrarCampo();

    if (fila.some(valor => valor.trim() !== '')) {
      filas.push(fila);
    }

    fila = [];
  };

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];

    if (entreComillas) {
      if (c === '"' && texto[i + 1] === '"') {
        // Comilla doble escapada dentro de un campo entrecomillado.
        campo += '"';
        i++;
      } else if (c === '"') {
        entreComillas = false;
      } else {
        campo += c;
      }
    } else if (c === '"') {
      entreComillas = true;
    } else if (c === ',') {
      cerrarCampo();
    } else if (c === '\n' || c === '\r') {
      // Soporta finales de línea CRLF (`\r\n`) consumiendo el `\n` contiguo.
      if (c === '\r' && texto[i + 1] === '\n') {
        i++;
      }

      cerrarFila();
    } else {
      campo += c;
    }
  }

  if (entreComillas) {
    throw new Error('El CSV tiene comillas sin cerrar.');
  }

  // Volcado del último campo/fila si el archivo no termina en salto de línea.
  if (campo !== '' || fila.length) {
    cerrarFila();
  }

  return filas;
}

/**
 * Carga la tabla de municipios de referencia de la Comunitat Valenciana desde CSV.
 * Además de mapear `codigo_ine -> nombre`, adjunta en `mapa.aliases` un `Map`
 * con variantes aceptadas (p. ej. en castellano) normalizadas mediante `clave()`.
 *
 * @param {string} [ruta] Ruta al archivo CSV de municipios (por defecto `municipios_cv.csv` junto al módulo).
 * @returns {Map<string, string> & { aliases: Map<string, Set<string>> }} Mapa de códigos INE a nombres oficiales.
 */
export function cargarMunicipios(
  ruta = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'municipios_cv.csv'
  )
) {
  const filas = parseCsv(fs.readFileSync(ruta, 'utf8'));
  const [cabecera, ...datos] = filas;

  const i = nombre => cabecera.indexOf(nombre);
  const mapa = new Map();
  mapa.aliases = new Map();

  for (const f of datos) {
    const codigo = (f[i('codigo_ine')] ?? '').trim();
    const nombre = (f[i('nombre')] ?? '').trim();
    if (!codigo || !nombre) continue;
    mapa.set(codigo, nombre);
    const alias = i('alias') >= 0 ? (f[i('alias')] ?? '').trim() : '';
    if (alias) mapa.aliases.set(codigo, new Set([clave(alias)]));
  }

  return mapa;
}

// ---------------------------------------------------------------------------
// Coordenadas: UTM 30N (ETRS89, EPSG:25830) -> WGS84 (EPSG:4326)
// Serie de Krüger sobre el elipsoide GRS80.
// ---------------------------------------------------------------------------

/**
 * Convierte coordenadas proyectadas UTM huso 30N (ETRS89, EPSG:25830) a coordenadas
 * geográficas decimales WGS84 (EPSG:4326) mediante la serie inversa de Krüger sobre el elipsoide GRS80.
 *
 * @param {number} este Coordenada Este (X) en metros.
 * @param {number} norte Coordenada Norte (Y) en metros.
 * @returns {{ longitud: number, latitud: number }} Longitud y latitud redondeadas a 6 decimales.
 */
export function utm30ToLonLat(este, norte) {
  // Parámetros geodésicos del elipsoide GRS80 y proyección UTM zona 30N.
  const a = 6378137;
  const f = 1 / 298.257222101;
  const k0 = 0.9996;
  const E0 = 500000;
  const lon0 = -3 * Math.PI / 180;

  // Tercer achatamiento (n) y sus potencias para las series de Krüger.
  const n = f / (2 - f);
  const n2 = n * n;
  const n3 = n2 * n;
  const n4 = n3 * n;

  // Radio rectificante del meridiano.
  const A = a / (1 + n) *
    (1 + n2 / 4 + n4 / 64);

  // Coeficientes beta de la transformación inversa de coordenadas proyectadas a conformes.
  const beta = [
    n / 2 - 2 * n2 / 3 + 37 * n3 / 96 - n4 / 360,
    n2 / 48 + n3 / 15 - 437 * n4 / 1440,
    17 * n3 / 480 - 37 * n4 / 840,
    4397 * n4 / 161280,
  ];

  // Coeficientes delta para pasar de latitud conforme (chi) a latitud geodésica.
  const delta = [
    2 * n - 2 * n2 / 3 - 2 * n3 + 116 * n4 / 45,
    7 * n2 / 3 - 8 * n3 / 5 - 227 * n4 / 45,
    56 * n3 / 15 - 136 * n3 / 35,
    4279 * n4 / 630,
  ];

  const xi = norte / (k0 * A);
  const eta = (este - E0) / (k0 * A);

  let xi2 = xi;
  let eta2 = eta;

  beta.forEach((b, idx) => {
    const j = 2 * (idx + 1);

    xi2 -= b * Math.sin(j * xi) * Math.cosh(j * eta);
    eta2 -= b * Math.cos(j * xi) * Math.sinh(j * eta);
  });

  // Latitud conforme intermedia.
  const chi = Math.asin(Math.sin(xi2) / Math.cosh(eta2));

  let lat = chi;

  delta.forEach((d, idx) => {
    lat += d * Math.sin(2 * (idx + 1) * chi);
  });

  const lon = lon0 + Math.atan2(
    Math.sinh(eta2),
    Math.cos(xi2)
  );

  // Redondeo a 6 decimales (~0.11 m en el ecuador).
  const grados = r =>
    Math.round(r * 180 / Math.PI * 1e6) / 1e6;

  return {
    longitud: grados(lon),
    latitud: grados(lat),
  };
}

/**
 * Parsea un valor numérico UTM admitiendo coma o punto como separador decimal.
 *
 * Expresión regular `/^-?\d+([.,]\d+)?$/`: exige signo opcional, parte entera
 * y parte decimal opcional separada por `.` o `,`.
 *
 * @param {*} texto Valor textual de coordenada.
 * @returns {number|null} Número parseado o `null` si el formato no es válido.
 */
const numeroUtm = texto => {
  const valor = String(texto ?? '').trim();

  if (!/^-?\d+([.,]\d+)?$/.test(valor)) {
    return null;
  }

  return Number(valor.replace(',', '.'));
};

/**
 * Extrae el par de coordenadas `(x, y)` de una geometría WKT de tipo `POINT(x y)`.
 *
 * Expresión regular `/^POINT\s*\(\s*(-?\d+(?:[.,]\d+)?)\s+(-?\d+(?:[.,]\d+)?)\s*\)$/i`:
 * captura dos números reales (con punto o coma decimal) separados por espacios dentro de `POINT(...)`.
 *
 * @param {*} wkt Cadena WKT de entrada.
 * @returns {{ x: number|null, y: number|null }|null} Coordenadas extraídas o `null` si no coincide.
 */
function leerWkt(wkt) {
  const m = /^POINT\s*\(\s*(-?\d+(?:[.,]\d+)?)\s+(-?\d+(?:[.,]\d+)?)\s*\)$/i
    .exec(String(wkt ?? '').trim());

  return m
    ? { x: numeroUtm(m[1]), y: numeroUtm(m[2]) }
    : null;
}

/**
 * Comprueba si un par de coordenadas UTM 30N es finito y cae dentro de la caja
 * envolvente definida para la Comunitat Valenciana.
 *
 * @param {number|null} x Coordenada Este UTM.
 * @param {number|null} y Coordenada Norte UTM.
 * @returns {boolean} `true` si ambas coordenadas son válidas y están en rango.
 */
const utmValido = (x, y) =>
  x !== null &&
  y !== null &&
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x >= UTM_MIN_X &&
  x <= UTM_MAX_X &&
  y >= UTM_MIN_Y &&
  y <= UTM_MAX_Y;

// ---------------------------------------------------------------------------
// Código postal: geocodificación inversa mediante Selenium (coordenadas-gps.com)
// ---------------------------------------------------------------------------


/**
 * Obtiene el código postal a partir de coordenadas geográficas usando Selenium.
 *
 * @param {number} latitud Latitud WGS84.
 * @param {number} longitud Longitud WGS84.
 * @param {string} [provinciaCodigo] Código INE de provincia (2 dígitos).
 * @param {object|null} [buscador] Instancia reutilizable de `crearBuscadorCoordenadas`.
 * @returns {Promise<string|null>} Código postal de 5 dígitos (`/^\d{5}$/`) o `null` si falla o no es válido.
 */
export async function obtenerCodigoPostal(
  latitud,
  longitud,
  provinciaCodigo = '',
  buscador = null,
) {
  // Si no se recibe un buscador externo, se crea y cierra una sesión propia en esta llamada.
  const propio = !buscador;
  const instancia = buscador ?? await crearBuscadorCoordenadas({ validar: coordenadasValidasEspana });
  try {
    const cp = await instancia.buscarCodigoPostal(latitud, longitud, '', provinciaCodigo);
    // `/^\d{5}$/`: valida que el resultado sea exactamente un código postal español de 5 dígitos.
    const codigoPostal = /^\d{5}$/.test(String(cp ?? '')) ? String(cp) : null;
    return codigoPostal;
  } catch (error) {
    console.warn(
      `Error consultando Selenium (${latitud}, ${longitud}): ${error.message}`
    );
    return null;
  } finally {
    if (propio) await instancia.cerrar();
  }
}

/**
 * Completa los códigos postales de las entidades mediante Selenium.
 *
 * Reutiliza una única sesión de navegador para todas las consultas pendientes.
 * Los errores se registran como avisos (`servicio_externo`), nunca como rechazos directos.
 *
 * @param {object[]} entidades Lista de entidades pendientes de código postal.
 * @param {object} informe Objeto acumulador de estadísticas, avisos y errores del proceso.
 * @returns {Promise<void>}
 */
async function completarCodigosPostales(entidades, informe) {
  const pendientes = entidades.filter(
    entidad =>
      entidad.latitud !== null &&
      entidad.longitud !== null
  );

  if (pendientes.length > 0) {
    const buscador = await crearBuscadorCoordenadas({ validar: coordenadasValidasEspana });
    try {
      for (const entidad of pendientes) {
        const codigoPostal = await obtenerCodigoPostal(
          entidad.latitud,
          entidad.longitud,
          entidad.en_localidad?.en_provincia?.codigo ?? '',
          buscador,
        );

        if (codigoPostal) {
          entidad.codigo_postal = codigoPostal;
        } else {
          // El identificador del informe conserva el ID original.
          const idOriginal = entidad.cod_entidad
            .slice(PREFIJO_FUENTE.length + 1);

          const yaTeniaAviso = informe.avisos.some(
            aviso => aviso.id === idOriginal
          );

          informe.avisos.push({
            id: idOriginal,
            campo: 'codigo_postal',
            categoria: 'servicio_externo',
            mensaje:
              'No se pudo obtener el código postal mediante Selenium. Se conserva codigo_postal = null.',
          });

          // con_avisos cuenta registros, no número de avisos.
          if (!yaTeniaAviso) {
            informe.resumen.con_avisos++;
          }
        }
      }
    } finally {
      await buscador.cerrar();
    }
  }

  informe.resumen.codigos_postales_obtenidos =
    entidades.filter(
      entidad => entidad.codigo_postal !== null
    ).length;

  informe.resumen.codigos_postales_no_obtenidos =
    entidades.filter(
      entidad => entidad.codigo_postal === null
    ).length;
}

// ---------------------------------------------------------------------------
// Extracción
// ---------------------------------------------------------------------------

/**
 * Extrae, valida, repara y normaliza los centros de la Comunitat Valenciana al esquema global.
 *
 * @param {string|object[]} entrada Contenido del CSV de la Comunitat Valenciana o array de registros del Wrapper CV.
 * @param {object} [opciones] Opciones de configuración de la extracción.
 * @param {Map<string,string>} [opciones.municipios] Mapa personalizado de municipios INE -> nombre oficial.
 * @param {boolean} [opciones.geocodificar] Si es `true`, activa geocodificación completa; si es `false`, omite Selenium; si se omite, completa solo códigos postales faltantes.
 * @param {object} [opciones.geocodificador] Instancia externa de geocodificador compatible con `.geocodificar(entidad)`.
 * @param {boolean} [opciones.headless=true] Indica si el navegador Selenium se ejecuta en modo headless.
 * @returns {Promise<{entidades: object[], informe: object}>} Entidades válidas y el informe detallado de ejecución.
 * @throws {Error} Si la entrada está vacía, tiene formato inválido o carece de columnas obligatorias.
 */
export async function extraerCV(entrada, opciones = {}) {
  const municipios =
    opciones.municipios ?? cargarMunicipios();

  let cabecera;
  let filasDatos;

  // Normalización de la entrada: soporta tanto array de objetos (wrapper) como texto CSV plano.
  if (Array.isArray(entrada)) {
    if (entrada.length === 0) {
      throw new Error(
        'La lista de registros de Comunitat Valenciana está vacía.'
      );
    }

    const clavesCabecera = [];
    const vistasCabecera = new Set();

    // Recopila la unión ordenada de claves de todos los objetos como cabecera.
    for (const registro of entrada) {
      if (!registro || typeof registro !== 'object' || Array.isArray(registro)) {
        throw new Error(
          'Cada registro de Comunitat Valenciana debe ser un objeto.'
        );
      }

      for (const claveColumna of Object.keys(registro)) {
        const limpia = claveColumna.trim();
        if (!vistasCabecera.has(limpia)) {
          vistasCabecera.add(limpia);
          clavesCabecera.push(limpia);
        }
      }
    }

    cabecera = clavesCabecera;

    const faltan = COLUMNAS_OBLIGATORIAS.filter(
      c => !cabecera.includes(c)
    );

    if (faltan.length) {
      throw new Error(
        `Faltan columnas obligatorias en el CSV: ${faltan.join(', ')}.`
      );
    }

    // Proyecta cada objeto a una fila posicional alineada con `cabecera`.
    filasDatos = entrada.map(registro =>
      cabecera.map(c =>
        registro[c] === null || registro[c] === undefined ? '' : String(registro[c])
      )
    );
  } else {
    const filas = parseCsv(entrada);

    if (filas.length < 2) {
      throw new Error(
        'El CSV está vacío o solo contiene la cabecera.'
      );
    }

    cabecera = filas[0].map(c => c.trim());

    const faltan = COLUMNAS_OBLIGATORIAS.filter(
      c => !cabecera.includes(c)
    );

    if (faltan.length) {
      throw new Error(
        `Faltan columnas obligatorias en el CSV: ${faltan.join(', ')}.`
      );
    }

    filasDatos = filas.slice(1);
  }

  // Estructura del informe de calidad e incidencias de la extracción.
  const informe = {
    fuente: 'Comunitat Valenciana',

    resumen: {
      leidos: filasDatos.length,
      cargados: 0,
      rechazados: 0,
      duplicados: 0,
      con_reparaciones: 0,
      con_avisos: 0,
      codigos_postales_obtenidos: 0,
      codigos_postales_no_obtenidos: 0,
      coordenadas_obtenidas: 0,
      coordenadas_no_obtenidas: 0,
    },

    rechazados: [],
    duplicados: [],
    reparados: [],
    avisos: [],
    geolocalizacion: [],

    marcadores_sin_dato: {
      email_zero_gva: 0,
      telefono_0: 0,
    },

    sin_dato_en_origen: {
      codigo_postal: 0,
      url: 0,
    },
  };

  const entidades = [];

  // Registro de IDs ya procesados: id -> { firma, fila } para detectar duplicados idénticos o en conflicto.
  const vistos = new Map();

  filasDatos.forEach((valores, indice) => {
    const fila = indice + 1;

    // Descarta filas cuyo número de columnas no coincide con la cabecera.
    if (valores.length !== cabecera.length) {
      informe.rechazados.push({
        fila,
        id: null,
        campo: null,
        categoria: 'formato',
        motivo:
          `Número de columnas incorrecto (${valores.length} en lugar de ${cabecera.length}).`,
      });

      return;
    }

    const r = Object.fromEntries(
      cabecera.map((c, i) => [c, valores[i]])
    );

    const id = limpiar(r.id);

    const reparados = [];
    const avisos = [];

    // Helpers locales por fila para registrar reparaciones, avisos o rechazos.
    const reparar = (
      campo,
      antes,
      despues,
      motivo,
      categoria = 'formato'
    ) => {
      reparados.push({
        fila,
        id,
        campo,
        categoria,
        antes,
        despues,
        motivo,
      });
    };

    const avisar = (
      campo,
      mensaje,
      categoria = 'formato'
    ) => {
      avisos.push({
        fila,
        id,
        campo,
        categoria,
        mensaje,
      });
    };

    const rechazar = (
      campo,
      motivo,
      categoria = 'faltante'
    ) => {
      informe.rechazados.push({
        fila,
        id,
        campo,
        categoria,
        motivo,
      });
    };

    // --- Identificador y duplicados

    if (!id) {
      return rechazar(
        'id',
        'Falta el identificador del centro.'
      );
    }

    // Firma serializada de los valores recortados para distinguir duplicados idénticos de conflictos.
    const firma = JSON.stringify(
      valores.map(v => v.trim())
    );

    if (vistos.has(id)) {
      const previo = vistos.get(id);

      const tipo =
        previo.firma === firma
          ? 'idéntico'
          : 'conflicto';

      informe.duplicados.push({
        fila,
        id,
        nombre: limpiar(r.nombre) || null,
        fila_original: previo.fila,
        categoria: 'duplicado',
        tipo,
        accion:
          `Se conserva la primera aparición (fila ${previo.fila}).`,
      });

      informe.resumen.duplicados++;

      return;
    }

    vistos.set(id, { firma, fila });

    // --- Nombre (obligatorio)

    const nombre = limpiar(r.nombre);

    if (!nombre) {
      return rechazar(
        'nombre',
        'El nombre del centro está vacío.'
      );
    }

    // --- Localidad y provincia (obligatorias)

    const codigoIne = String(
      r.cod_ine_mun ?? ''
    ).trim();

    let municipio = limpiar(r.municipio);

    // `/^\d{5}$/`: exige código INE municipal de exactamente 5 dígitos.
    if (!/^\d{5}$/.test(codigoIne)) {
      return rechazar(
        'cod_ine_mun',
        `Código de municipio no válido: "${codigoIne}".`,
        'formato'
      );
    }

    const codigoProvincia = codigoIne.slice(0, 2);

    if (!PROVINCIAS[codigoProvincia]) {
      return rechazar(
        'cod_ine_mun',
        `El código de municipio ${codigoIne} no pertenece a la Comunitat Valenciana.`,
        'semantico'
      );
    }

    if (!municipio) {
      return rechazar(
        'municipio',
        'El nombre del municipio está vacío.'
      );
    }

    // Comprobación semántica contra el nomenclátor oficial y sus alias aceptados.
    const esperado = municipios.get(codigoIne);

    const aliasAceptado =
      esperado !== undefined &&
      municipios.aliases?.get(codigoIne)?.has(clave(municipio));

    if (aliasAceptado) {
      reparar(
        'municipio',
        municipio,
        esperado,
        `Variante en castellano del nombre oficial del municipio para el código ${codigoIne}; se normaliza al nombre de referencia.`,
        'semantico'
      );
      municipio = esperado;
    }

    if (
      esperado !== undefined &&
      !aliasAceptado &&
      clave(esperado) !== clave(municipio)
    ) {
      return rechazar(
        'municipio',
        `Incoherencia semántica: el código ${codigoIne} corresponde a "${esperado}", no a "${municipio}".`,
        'semantico'
      );
    }

    // El prefijo del código INE prevalece sobre la columna `provincia` si hay discrepancia.
    const nombreProvincia = PROVINCIAS[codigoProvincia];

    const provinciaOrigen = limpiar(r.provincia);

    if (provinciaOrigen !== nombreProvincia) {
      reparar(
        'provincia',
        provinciaOrigen,
        nombreProvincia,
        `La provincia del origen no coincide con el prefijo ${codigoProvincia} del código de municipio ${codigoIne}; manda el código.`,
        'semantico'
      );
    }

    // --- Ámbito

    const sector = limpiar(r.sector);

    const ambito = sector
      ? AMBITO_POR_SECTOR[clave(sector)] ?? null
      : null;

    if (!ambito) {
      return rechazar(
        'sector',
        sector
          ? `Sector sin correspondencia con el enum Ambito: "${sector}".`
          : 'Sector vacío; el ámbito es obligatorio.',
        sector ? 'semantico' : 'faltante',
      );
    }

    // --- Dirección

    const direccion = limpiar(r.domici);

    if (!direccion) {
      return rechazar(
        'domici',
        'Falta la dirección; es un criterio obligatorio de búsqueda.',
        'faltante'
      );
    }

    // --- Coordenadas

    let longitud = null;
    let latitud = null;

    const wkt = leerWkt(r.WKT);

    let x = numeroUtm(r.x_25830);
    let y = numeroUtm(r.y_25830);

    const textoX = String(r.x_25830 ?? '').trim();
    const textoY = String(r.y_25830 ?? '').trim();

    // Registra reparación si las coordenadas venían con coma decimal.
    if (
      (textoX.includes(',') && x !== null) ||
      (textoY.includes(',') && y !== null)
    ) {
      reparar(
        'x_25830/y_25830',
        `${textoX} ${textoY}`,
        `${x} ${y}`,
        'Coma decimal sustituida por punto.',
        'formato'
      );
    }

    // Si x/y no son válidas, intentar recuperar las coordenadas del WKT.

    if (
      !utmValido(x, y) &&
      wkt &&
      utmValido(wkt.x, wkt.y)
    ) {
      reparar(
        'x_25830/y_25830',
        `${textoX || '(vacío)'} ${textoY || '(vacío)'}`,
        `${wkt.x} ${wkt.y}`,
        'Coordenada no válida o ausente; recuperada del campo WKT.',
        'faltante'
      );

      x = wkt.x;
      y = wkt.y;
    }

    if (utmValido(x, y)) {
      ({ longitud, latitud } = utm30ToLonLat(x, y));

      // Avisa si el punto WKT discrepa en más de 1 metro respecto a x_25830/y_25830.
      if (
        wkt &&
        utmValido(wkt.x, wkt.y) &&
        (
          Math.abs(wkt.x - x) > 1 ||
          Math.abs(wkt.y - y) > 1
        )
      ) {
        avisar(
          'WKT',
          `El campo WKT (${wkt.x} ${wkt.y}) no coincide con x/y (${x} ${y}). Se usa x/y.`,
          'semantico'
        );
      }
    } else {
      avisar(
        'x_25830/y_25830',
        `Coordenadas ausentes, de marcador (p. ej. 9999999) o fuera de la Comunitat Valenciana: "${textoX} ${textoY}". longitud/latitud = null.`,
        'rango'
      );
    }

    // --- Contacto

    // Regla: reparar solo si queda válido;
    // si no, conservar el original e informar.

    const telefonos = procesarTelefonos(r.telefono);
    const emails = procesarEmails(r.email);

    for (const [campo, res] of [
      ['telefono', telefonos],
      ['email', emails],
    ]) {
      if (res.estado === 'marcador') {
        informe.marcadores_sin_dato[
          campo === 'email'
            ? 'email_zero_gva'
            : 'telefono_0'
        ]++;
      }

      if (res.estado === 'reparado') {
        reparar(
          campo,
          res.original.trim(),
          res.valor,
          'Valor no válido reparado; el resultado es válido.'
        );
      }

      if (res.estado === 'conservado') {
        avisar(
          campo,
          `No se puede reparar: se conserva el original "${res.valor}".`
        );
      }
    }

    const contactos = [
      telefonos.valor,
      emails.valor,
    ].filter(Boolean);

    // --- Datos no disponibles en el CSV

    const cpOrigen = limpiar(r.codigo_postal);
    // `/^\d{5}$/`: acepta código postal preexistente solo si tiene 5 dígitos y coincide con la provincia.
    const codigoPostalInicial = cpOrigen && /^\d{5}$/.test(cpOrigen) && cpOrigen.slice(0, 2) === codigoProvincia
      ? cpOrigen
      : null;

    if (!codigoPostalInicial) informe.sin_dato_en_origen.codigo_postal++;
    informe.sin_dato_en_origen.url++;

    // --- Construcción de la entidad

    entidades.push({
      cod_entidad: `${PREFIJO_FUENTE}:${id}`,
      nombre,
      ambito,
      direccion,

      // Se completará posteriormente mediante Selenium si falta en el origen.
      codigo_postal: codigoPostalInicial,

      longitud,
      latitud,

      descripcion: limpiar(r.tipo_centro),

      contacto: contactos.length
        ? contactos.join(SEPARADOR)
        : null,

      url: null,

      en_localidad: {
        codigo: codigoIne,
        nombre: municipio,

        en_provincia: {
          codigo: codigoProvincia,
          nombre: nombreProvincia,
        },
      },
    });

    if (reparados.length) {
      informe.reparados.push(...reparados);
      informe.resumen.con_reparaciones++;
    }

    if (avisos.length) {
      informe.avisos.push(...avisos);
      informe.resumen.con_avisos++;
    }
  });

  // -------------------------------------------------------------------------
  // Enriquecimiento de datos: obtención de códigos postales y coordenadas
  // -------------------------------------------------------------------------

  if (opciones.geocodificar === true || opciones.geocodificador) {
    // Modo geocodificación completa (flujo compartido con el geocodificador general).
    const geocodificador = opciones.geocodificador ?? await crearGeocodificador({
      territorio: 'ES',
      headless: opciones.headless ?? true,
    });
    try {
      for (const [indice, entidad] of entidades.entries()) {
        // Se conservan las coordenadas válidas del CSV; Selenium solo las completa si faltan.
        const faltanCoordenadas = entidad.latitud === null || entidad.longitud === null;
        const faltaCodigoPostal = !entidad.codigo_postal;
        if (!faltanCoordenadas && !faltaCodigoPostal) continue;

        console.log(`[GEOCODIFICACIÓN] ${indice + 1}/${entidades.length}: buscando ${entidad.cod_entidad} — ${entidad.nombre}`);
        const geo = await geocodificador.geocodificar(entidad);
        if (geo.latitud != null && geo.longitud != null) {
          console.log(`[GEOCODIFICACIÓN] ${entidad.cod_entidad}: coordenadas obtenidas${geo.codigo_postal ? `; CP ${geo.codigo_postal}` : '; sin CP válido'}.`);
        } else {
          console.log(`[GEOCODIFICACIÓN] ${entidad.cod_entidad}: sin resultado${geo.motivo ? ` — ${geo.motivo}` : '.'}`);
        }
        informe.geolocalizacion.push({
          id: entidad.cod_entidad, consulta: geo.consulta ?? null,
          estado: geo.estado, motivo: geo.motivo ?? null,
          candidato: geo.candidato ?? null,
        });

        if (faltanCoordenadas && geo.latitud != null && geo.longitud != null) {
          entidad.latitud = geo.latitud;
          entidad.longitud = geo.longitud;
          informe.reparados.push({
            id: entidad.cod_entidad, campo: 'latitud_longitud', categoria: 'faltante',
            antes: null,
            despues: `${geo.latitud}, ${geo.longitud}`,
            motivo: 'Coordenadas obtenidas mediante Selenium, siguiendo el flujo de geocodificación de Catalunya.',
          });
        }
        if (faltaCodigoPostal && geo.codigo_postal) {
          entidad.codigo_postal = geo.codigo_postal;
          informe.reparados.push({
            id: entidad.cod_entidad, campo: 'codigo_postal', categoria: 'faltante',
            antes: null, despues: geo.codigo_postal,
            motivo: 'Código postal obtenido por geocodificación inversa con Selenium en coordenadas-gps.com.',
          });
        }

        if ((faltaCodigoPostal && !geo.codigo_postal) || (faltanCoordenadas && (geo.latitud == null || geo.longitud == null))) {
          informe.avisos.push({
            id: entidad.cod_entidad, campo: 'codigo_postal/latitud_longitud', categoria: 'servicio_externo',
            mensaje: geo.motivo ?? 'No se pudo completar toda la geolocalización; se rechazará el registro si falta un criterio obligatorio.',
          });
        }
      }
    } finally {
      if (!opciones.geocodificador) await geocodificador.cerrar();
    }
    informe.resumen.codigos_postales_obtenidos = entidades.filter(e => e.codigo_postal !== null).length;
    informe.resumen.codigos_postales_no_obtenidos = entidades.filter(e => e.codigo_postal === null).length;
    informe.resumen.coordenadas_obtenidas = entidades.filter(e => e.latitud !== null && e.longitud !== null).length;
    informe.resumen.coordenadas_no_obtenidas = entidades.filter(e => e.latitud === null || e.longitud === null).length;
    informe.resumen.con_reparaciones = new Set(informe.reparados.map(r => r.id).filter(Boolean)).size;
    informe.resumen.con_avisos = new Set(informe.avisos.map(a => a.id).filter(Boolean)).size;
  } else if (opciones.geocodificar === false) {
    // Modo sin geocodificación externa: solo actualiza contadores del resumen.
    informe.resumen.codigos_postales_obtenidos = entidades.filter(e => e.codigo_postal !== null).length;
    informe.resumen.codigos_postales_no_obtenidos = entidades.filter(e => e.codigo_postal === null).length;
    informe.resumen.coordenadas_obtenidas = entidades.filter(e => e.latitud !== null && e.longitud !== null).length;
    informe.resumen.coordenadas_no_obtenidas = entidades.filter(e => e.latitud === null || e.longitud === null).length;
  } else {
    // Modo por defecto: geocodificación inversa únicamente para obtener códigos postales faltantes.
    const pendientesCp = entidades.filter(e => e.codigo_postal === null);
    if (pendientesCp.length > 0) {
      await completarCodigosPostales(pendientesCp, informe);
    }
    informe.resumen.codigos_postales_obtenidos = entidades.filter(e => e.codigo_postal !== null).length;
    informe.resumen.codigos_postales_no_obtenidos = entidades.filter(e => e.codigo_postal === null).length;
    informe.resumen.coordenadas_obtenidas = entidades.filter(e => e.latitud !== null && e.longitud !== null).length;
    informe.resumen.coordenadas_no_obtenidas = entidades.filter(e => e.latitud === null || e.longitud === null).length;
  }

  // Validación final de criterios obligatorios tras el enriquecimiento;
  // se recorre en orden inverso para poder eliminar con `splice` sin desplazar índices.
  for (let i = entidades.length - 1; i >= 0; i--) {
    const entidad = entidades[i];
    const faltantes = [
      !entidad.cod_entidad && ['cod_entidad', 'Falta el código de entidad.'],
      !entidad.nombre && ['nombre', 'Falta el nombre de la entidad.'],
      !entidad.direccion && ['direccion', 'Falta la dirección.'],
      !/^\d{5}$/.test(String(entidad.codigo_postal ?? '')) && ['codigo_postal', 'No se obtuvo un código postal válido.'],
      !Number.isFinite(entidad.latitud) && ['latitud', 'No se obtuvo una latitud válida.'],
      !Number.isFinite(entidad.longitud) && ['longitud', 'No se obtuvo una longitud válida.'],
      !entidad.ambito && ['ambito', 'No se pudo asignar un ámbito válido.'],
      !entidad.en_localidad?.codigo || !entidad.en_localidad?.nombre ? ['en_localidad', 'Falta la localidad.'] : null,
      !entidad.en_localidad?.en_provincia?.codigo || !entidad.en_localidad?.en_provincia?.nombre ? ['en_provincia', 'Falta la provincia.'] : null,
    ].filter(Boolean);
    if (!faltantes.length) continue;
    informe.rechazados.push({
      fila: null, id: entidad.cod_entidad,
      campo: faltantes.map(([campo]) => campo).join(', '), categoria: 'faltante',
      motivo: faltantes.map(([, motivo]) => motivo).join(' '),
    });
    entidades.splice(i, 1);
  }

  // -------------------------------------------------------------------------
  // Finalización del informe
  // -------------------------------------------------------------------------

  informe.resumen.cargados = entidades.length;
  informe.resumen.rechazados = informe.rechazados.length;

  posiblesDuplicados(entidades, informe);
  contarPorCategoria(informe);

  return {
    entidades,
    informe,
  };
}

// ---------------------------------------------------------------------------
// Uso desde consola
// ---------------------------------------------------------------------------

// Ejecuta la extracción CLI únicamente cuando el módulo se invoca de forma directa.
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [entrada, salida] = process.argv.slice(2);

  if (!entrada) {
    console.error(
      'Uso: node extractor.mjs entrada.csv [salida.json]'
    );

    process.exit(1);
  }

  try {
    const { entidades, informe } = await extraerCV(
      fs.readFileSync(entrada, 'utf8')
    );

    const raizProyecto = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const destino = salida ?? path.join(raizProyecto, 'data/output/valenciana/entidades_CV.json');
    fs.mkdirSync(path.dirname(destino), { recursive: true });

    fs.writeFileSync(
      destino,
      JSON.stringify(entidades, null, 2),
      'utf8'
    );

    fs.writeFileSync(
      destino.replace(/\.json$/i, '') + '.informe.json',
      JSON.stringify(informe, null, 2),
      'utf8'
    );

    const r = informe.resumen;

    console.log(
      `Leídos ${r.leidos} · cargados ${r.cargados} · rechazados ${r.rechazados} · duplicados ${r.duplicados} · con reparaciones ${r.con_reparaciones} · con avisos ${r.con_avisos}`
    );

    console.log(
      `Códigos postales obtenidos: ${r.codigos_postales_obtenidos} · no obtenidos: ${r.codigos_postales_no_obtenidos}`
    );

    console.log(
      `Salida: ${destino} (+ .informe.json)`
    );

  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}
