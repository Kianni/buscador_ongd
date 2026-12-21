/**
 * @fileoverview Utilidades para categorizar incidencias ETL y detectar posibles
 * entidades duplicadas con distinto identificador dentro de una misma fuente.
 */

/**
 * Clasificación de incidencias según la tipología de errores ETL del enunciado.
 * Mapea cada clave interna a su etiqueta legible en los informes.
 */
export const CATEGORIAS = {
  formato: 'Formato',
  faltante: 'Valor faltante o nulo',
  rango: 'Fuera de rango',
  duplicado: 'Duplicado',
  semantico: 'Semántico / inconsistente',
};

/**
 * Añade `resumen.por_categoria` al informe con el conteo de incidencias de cada tipo
 * agrupadas en `rechazados`, `reparados`, `avisos` y `duplicados` (incluidos posibles duplicados).
 *
 * @param {object} informe - Objeto de informe ETL con `resumen` y listas de incidencias.
 * @returns {object} El mismo objeto `informe` mutado con `resumen.por_categoria`.
 */
export function contarPorCategoria(informe) {
  const cuenta = Object.fromEntries(Object.keys(CATEGORIAS).map(c => [c, { rechazados: 0, reparados: 0, avisos: 0, duplicados: 0 }]));
  for (const [lista, clave] of [['rechazados', 'rechazados'], ['reparados', 'reparados'], ['avisos', 'avisos'], ['duplicados', 'duplicados'], ['posibles_duplicados', 'duplicados']]) {
    for (const i of informe[lista] ?? []) (cuenta[i.categoria] ?? (cuenta[i.categoria] = { rechazados: 0, reparados: 0, avisos: 0, duplicados: 0 }))[clave]++;
  }
  informe.resumen.por_categoria = cuenta;
  return informe;
}

/**
 * Normaliza un texto eliminando diacríticos, convirtiendo a mayúsculas y conservando
 * solo caracteres alfanuméricos para comparar nombres de forma robusta.
 *
 * @param {*} t - Texto a normalizar.
 * @returns {string} Clave alfanumérica normalizada.
 */
const normaliza = t => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Campos funcionales evaluados al comparar dos entidades candidatas a duplicado. */
const CAMPOS_COMPARADOS = ['direccion', 'codigo_postal', 'contacto', 'descripcion', 'ambito', 'url', 'longitud', 'latitud'];
/** Comprueba si un valor de campo se considera vacío. @param {*} v @returns {boolean} */
const vacio = v => v === null || v === undefined || v === '';

/**
 * Compara dos entidades con mismo nombre y localidad para determinar si se trata
 * de una repetición del volcado, una versión más incompleta o recursos distintos del mismo centro.
 *
 * @param {object} a - Primera entidad observada.
 * @param {object} b - Segunda entidad con la misma clave nombre+localidad.
 * @returns {{ evidencia: 'identica'|'una_incompleta'|'distintos', diferencias: Array<string>, masCompleta?: string }}
 *   Diagnóstico de similitud y lista de campos que difieren.
 */
function compararPareja(a, b) {
  const diferentes = [], incompletaA = [], incompletaB = [];
  for (const c of CAMPOS_COMPARADOS) {
    if (a[c] === b[c]) continue;
    if (vacio(a[c]) && !vacio(b[c])) incompletaA.push(c);
    else if (!vacio(a[c]) && vacio(b[c])) incompletaB.push(c);
    else diferentes.push(c);
  }
  if (!diferentes.length && !incompletaA.length && !incompletaB.length) return { evidencia: 'identica', diferencias: [] };
  if (!diferentes.length) return { evidencia: 'una_incompleta', diferencias: [...incompletaA, ...incompletaB], masCompleta: incompletaA.length >= incompletaB.length ? 'la primera' : 'la segunda' };
  return { evidencia: 'distintos', diferencias: [...diferentes, ...incompletaA, ...incompletaB] };
}

/** Plantillas de acción recomendada según el tipo de evidencia detectado entre dos entidades. */
const TEXTO_EVIDENCIA = {
  identica: 'Idénticos en todos los campos salvo el id: probable fila repetida del volcado. Se conservan ambos; revisar y borrar uno a mano.',
  una_incompleta: p => `Iguales, pero ${p.masCompleta} está más completa (diferencia en: ${p.diferencias.join(', ')}). Se conservan ambos; revisar si se puede quedar solo la completa.`,
  distintos: p => `Se distinguen en: ${p.diferencias.join(', ')}. Parecen recursos distintos del mismo centro. Se conservan ambos.`,
};

/**
 * Detecta posibles duplicados con identificador distinto (mismo nombre normalizado y misma localidad).
 * Solo registra avisos en `informe.posibles_duplicados`; no elimina ninguna entidad de la lista.
 *
 * @param {Array<object>} entidades - Lista de entidades válidas extraídas.
 * @param {object} informe - Objeto de informe donde se almacenará `posibles_duplicados`.
 * @returns {void}
 */
export function posiblesDuplicados(entidades, informe) {
  const vistos = new Map();
  informe.posibles_duplicados = [];
  for (const e of entidades) {
    const clave = `${normaliza(e.nombre)}|${e.en_localidad.codigo}`;
    const previo = vistos.get(clave);
    if (previo) {
      const cmp = compararPareja(previo, e);
      const t = TEXTO_EVIDENCIA[cmp.evidencia];
      informe.posibles_duplicados.push({
        id: e.cod_entidad.split(':')[1], nombre: e.nombre, localidad: e.en_localidad.nombre,
        duplica_a: previo.cod_entidad.split(':')[1], nombre_duplica_a: previo.nombre,
        categoria: 'duplicado', tipo: 'posible', evidencia: cmp.evidencia, diferencias: cmp.diferencias,
        accion: typeof t === 'function' ? t(cmp) : t,
      });
    } else vistos.set(clave, e);
  }
}
