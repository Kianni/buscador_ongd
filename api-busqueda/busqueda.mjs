/**
 * Lógica de dominio de la API de Búsqueda.
 *
 * Implementa dos operaciones completamente independientes:
 * 1. `ejecutarBusqueda`: búsqueda paginada y filtrada que NUNCA expone `latitud` ni `longitud`.
 * 2. `ejecutarMapa`: consulta de todos los registros geolocalizados SIN filtros,
 *    proyectados únicamente con los 8 campos necesarios para pintar marcadores y popups.
 */

/** Valores permitidos para el filtro de ámbito de actuación (`tipo` / `ambito`). */
export const AMBITOS = Object.freeze([
  'MAYORES',
  'DISCAPACIDAD',
  'SALUD_MENTAL',
  'INFANCIA_Y_JUVENTUD',
  'MUJER',
  'MIGRACION',
  'INCLUSION_SOCIAL',
  'EDUCACION_Y_FORMACION',
  'EMPLEO_E_INSERCION_LABORAL',
  'SALUD_Y_ATENCION_SOCIOSANITARIA',
  'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  'CULTURA_Y_DESARROLLO_COMUNITARIO',
]);

/** Fuentes regionales válidas para el parámetro `fuente`. */
export const FUENTES = Object.freeze(['CAN', 'CAT', 'CV']);
/** Límite mínimo de resultados por página. */
export const LIMITE_MIN = 1;
/** Límite máximo de resultados por página. */
export const LIMITE_MAX = 500;

const CONJUNTO_AMBITOS = new Set(AMBITOS);
const CONJUNTO_FUENTES = new Set(FUENTES);

/**
 * Error de validación lanzado cuando algún parámetro de consulta (`query string`) es inválido.
 * Se traduce a HTTP 400 (`PARAMETRO_NO_VALIDO`) en el servidor.
 */
export class ErrorParametro extends Error {
  /**
   * @param {string} mensaje Descripción legible del problema.
   * @param {object} [detalles] Información estructurada sobre el parámetro rechazado.
   */
  constructor(mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorParametro';
    this.codigo = 'PARAMETRO_NO_VALIDO';
    if (detalles !== undefined) this.detalles = detalles;
  }
}

/** Normaliza texto para comparaciones insensibles a mayúsculas y tildes. */
export function normalizarTexto(valor) {
  return String(valor ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Comprueba si una cadena corresponde a un código INE de provincia (2 dígitos). */
export function esCodigoProvincia(valor) {
  return /^\d{2}$/.test(valor);
}

/** Comprueba si una cadena corresponde a un código INE de municipio/localidad (5 dígitos). */
export function esCodigoLocalidad(valor) {
  return /^\d{5}$/.test(valor);
}

/**
 * Verifica que un registro disponga de coordenadas numéricas finitas dentro de los límites WGS84.
 *
 * @param {object} registro Registro procedente de Supabase, memoria o archivo local.
 * @returns {boolean} `true` si posee latitud y longitud válidas.
 */
export function tieneCoordenadasValidas(registro) {
  if (!registro || registro.latitud === null || registro.latitud === undefined || registro.longitud === null || registro.longitud === undefined) {
    return false;
  }
  const lat = Number(registro.latitud);
  const lon = Number(registro.longitud);
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/**
 * Extrae y unifica la estructura de `localidad` y `provincia` independientemente de si
 * el registro proviene del formato PostgREST (`localidad.provincia`) o del formato interno
 * del almacén (`en_localidad.en_provincia`).
 *
 * @param {object} registro Registro de entidad en cualquiera de los dos formatos.
 * @returns {{localidad: {codigo: string|null, nombre: string|null}, provincia: {codigo: string|null, nombre: string|null}}}
 */
function extraerLocalidadYProvincia(registro) {
  const locRaw = registro?.localidad ?? registro?.en_localidad ?? null;
  const provRaw =
    (typeof locRaw === 'object' && locRaw !== null ? locRaw.provincia ?? locRaw.en_provincia : null) ??
    registro?.provincia ??
    null;

  return {
    localidad:
      typeof locRaw === 'string'
        ? { codigo: null, nombre: locRaw }
        : { codigo: locRaw?.codigo ?? null, nombre: locRaw?.nombre ?? null },
    provincia:
      typeof provRaw === 'string'
        ? { codigo: null, nombre: provRaw }
        : { codigo: provRaw?.codigo ?? null, nombre: provRaw?.nombre ?? null },
  };
}

/**
 * Obtiene el código de fuente (`CAN`, `CAT`, `CV`) a partir del campo explícito o del
 * prefijo de `cod_entidad`.
 *
 * @param {object} registro Registro de entidad.
 * @returns {string|null} Identificador de fuente o `null` si no es reconocible.
 */
function inferirFuente(registro) {
  if (registro?.fuente) return registro.fuente;
  const prefijo = String(registro?.cod_entidad ?? '').split(':')[0];
  return CONJUNTO_FUENTES.has(prefijo) ? prefijo : null;
}

/**
 * Proyección estricta para resultados de búsqueda por filtros.
 * NUNCA incluye latitud ni longitud.
 */
export function proyectarResultadoBusqueda(registro) {
  const { localidad, provincia } = extraerLocalidadYProvincia(registro);
  return {
    cod_entidad: registro.cod_entidad,
    nombre: registro.nombre,
    ambito: registro.ambito ?? null,
    direccion: registro.direccion ?? null,
    codigo_postal: registro.codigo_postal ?? null,
    localidad: {
      codigo: localidad.codigo,
      nombre: localidad.nombre,
    },
    provincia: {
      codigo: provincia.codigo,
      nombre: provincia.nombre,
    },
    descripcion: registro.descripcion ?? null,
    contacto: registro.contacto ?? null,
    url: registro.url ?? null,
    fuente: inferirFuente(registro),
  };
}

/**
 * Proyección estricta para puntos del mapa (OpenLayers).
 * Incluye únicamente los 8 campos esenciales para marcadores y etiquetas/popups.
 */
export function proyectarPuntoMapa(registro) {
  const { localidad, provincia } = extraerLocalidadYProvincia(registro);
  return {
    cod_entidad: registro.cod_entidad,
    nombre: registro.nombre,
    ambito: registro.ambito ?? null,
    direccion: registro.direccion ?? null,
    localidad: localidad.nombre,
    provincia: provincia.nombre,
    latitud: Number(registro.latitud),
    longitud: Number(registro.longitud),
  };
}

/**
 * Lee y recorta un parámetro de `URLSearchParams`; devuelve `null` si falta o está vacío.
 *
 * @param {URLSearchParams} searchParams Parámetros de la URL.
 * @param {string} clave Nombre del parámetro.
 * @returns {string|null} Valor recortado o `null`.
 */
function obtenerParametro(searchParams, clave) {
  const valor = searchParams.get(clave);
  if (valor === null) return null;
  const limpio = valor.trim();
  return limpio === '' ? null : limpio;
}

/**
 * Valida y parsea los parámetros de consulta de GET /api/busqueda.
 */
export function parsearFiltrosBusqueda(entrada) {
  const params = entrada instanceof URLSearchParams ? entrada : new URLSearchParams(entrada ?? '');
  const filtros = {};
  const filtrosAplicados = {};

  const q = obtenerParametro(params, 'q');
  if (q !== null) {
    filtros.q = q;
    filtrosAplicados.q = q;
  }

  const nombre = obtenerParametro(params, 'nombre');
  if (nombre !== null) {
    filtros.nombre = nombre;
    filtrosAplicados.nombre = nombre;
  }

  const tipo = obtenerParametro(params, 'tipo');
  const ambito = obtenerParametro(params, 'ambito');
  const valorTipo = tipo ?? ambito;
  if (valorTipo !== null) {
    const nombreParam = tipo !== null ? 'tipo' : 'ambito';
    if (!CONJUNTO_AMBITOS.has(valorTipo)) {
      throw new ErrorParametro(
        `El parámetro "${nombreParam}" tiene un valor no válido: "${valorTipo}".`,
        { parametro: nombreParam, valor: valorTipo, permitidos: [...AMBITOS] },
      );
    }
    filtros.ambito = valorTipo;
    filtrosAplicados[nombreParam] = valorTipo;
  }

  const provincia = obtenerParametro(params, 'provincia');
  if (provincia !== null) {
    filtros.provincia = provincia;
    filtrosAplicados.provincia = provincia;
  }

  const localidad = obtenerParametro(params, 'localidad');
  if (localidad !== null) {
    filtros.localidad = localidad;
    filtrosAplicados.localidad = localidad;
  }

  const codigoPostal = obtenerParametro(params, 'codigo_postal');
  if (codigoPostal !== null) {
    if (!/^\d{5}$/.test(codigoPostal)) {
      throw new ErrorParametro(
        'El parámetro "codigo_postal" debe contener exactamente 5 dígitos.',
        { parametro: 'codigo_postal', valor: codigoPostal },
      );
    }
    filtros.codigo_postal = codigoPostal;
    filtrosAplicados.codigo_postal = codigoPostal;
  }

  const fuente = obtenerParametro(params, 'fuente');
  if (fuente !== null) {
    if (!CONJUNTO_FUENTES.has(fuente)) {
      throw new ErrorParametro(
        `El parámetro "fuente" debe ser uno de: ${FUENTES.join(', ')}.`,
        { parametro: 'fuente', valor: fuente, permitidos: [...FUENTES] },
      );
    }
    filtros.fuente = fuente;
    filtrosAplicados.fuente = fuente;
  }

  const limiteRaw = obtenerParametro(params, 'limite');
  if (limiteRaw !== null) {
    if (!/^\d+$/.test(limiteRaw)) {
      throw new ErrorParametro(
        `El parámetro "limite" debe ser un entero entre ${LIMITE_MIN} y ${LIMITE_MAX}.`,
        { parametro: 'limite', valor: limiteRaw },
      );
    }
    const limite = Number(limiteRaw);
    if (!Number.isSafeInteger(limite) || limite < LIMITE_MIN || limite > LIMITE_MAX) {
      throw new ErrorParametro(
        `El parámetro "limite" debe ser un entero entre ${LIMITE_MIN} y ${LIMITE_MAX}.`,
        { parametro: 'limite', valor: limiteRaw },
      );
    }
    filtros.limite = limite;
    filtrosAplicados.limite = limite;
  }

  const desplazamientoRaw = obtenerParametro(params, 'desplazamiento');
  if (desplazamientoRaw !== null) {
    if (!/^\d+$/.test(desplazamientoRaw)) {
      throw new ErrorParametro(
        'El parámetro "desplazamiento" debe ser un entero mayor o igual que 0.',
        { parametro: 'desplazamiento', valor: desplazamientoRaw },
      );
    }
    const desplazamiento = Number(desplazamientoRaw);
    if (!Number.isSafeInteger(desplazamiento) || desplazamiento < 0) {
      throw new ErrorParametro(
        'El parámetro "desplazamiento" debe ser un entero mayor o igual que 0.',
        { parametro: 'desplazamiento', valor: desplazamientoRaw },
      );
    }
    filtros.desplazamiento = desplazamiento;
    filtrosAplicados.desplazamiento = desplazamiento;
  }

  return { filtros, filtrosAplicados };
}

/**
 * Valida que GET /api/mapa no reciba parámetros de filtro.
 */
export function validarSinParametrosMapa(entrada) {
  const params = entrada instanceof URLSearchParams ? entrada : new URLSearchParams(entrada ?? '');
  const claves = [...new Set(params.keys())];
  if (claves.length > 0) {
    throw new ErrorParametro(
      'GET /api/mapa es una consulta sin filtros independiente de la búsqueda y no admite parámetros de consulta.',
      { parametros: claves },
    );
  }
}

/**
 * Función 1: Búsqueda por filtros (sin coordenadas).
 */
export async function ejecutarBusqueda(repositorio, searchParams) {
  const { filtros, filtrosAplicados } = parsearFiltrosBusqueda(searchParams);
  const respuesta = await repositorio.buscar(filtros);
  const resultados = respuesta.resultados.map(proyectarResultadoBusqueda);
  return {
    total: respuesta.total,
    devueltos: resultados.length,
    filtros_aplicados: filtrosAplicados,
    resultados,
  };
}

/**
 * Función 2: Mapa sin filtros (todos los registros con coordenadas válidas).
 */
export async function ejecutarMapa(repositorio, searchParams) {
  validarSinParametrosMapa(searchParams);
  const registros = await repositorio.listarParaMapa();
  const puntos = registros.filter(tieneCoordenadasValidas).map(proyectarPuntoMapa);
  return {
    total: puntos.length,
    puntos,
  };
}

/**
 * Catálogo auxiliar de valores disponibles para los desplegables de búsqueda.
 */
export async function obtenerFiltrosDisponibles(repositorio) {
  const { provincias, localidades } = await repositorio.listarFiltros();
  return {
    ambitos: [...AMBITOS],
    fuentes: [...FUENTES],
    provincias,
    localidades,
  };
}
