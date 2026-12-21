/**
 * @fileoverview Wrapper de Catalunya (CAT).
 * Valida la sintaxis y estructura mínima del XML crudo y lo transforma a JSON
 * estructurado sin aplicar reglas de negocio ni transformaciones de dominio.
 */
import { createRequire } from 'node:module';

// Se reutiliza la dependencia `fast-xml-parser` instalada en el extractor de Catalunya.
const require = createRequire(new URL('../../extractors/catalunya/package.json', import.meta.url));
const { XMLParser, XMLValidator } = require('fast-xml-parser');

/**
 * Etiquetas XML esperadas dentro de cada elemento `<entitat>`.
 * Un registro se considera válido si posee al menos una de estas claves.
 * @type {string[]}
 */
const CAMPOS_ESPERADOS = [
  'n_mero_registre',
  'nom_de_l_entitat',
  'naturalesa',
  'cif_entitat',
  'adre_a',
  'codi_postal',
  'municipi',
  'tel_fon',
  'tel_fon_m_bil',
  'correu_electr_nic',
  'web',
];

/**
 * Error de validación de formato o estructura XML devuelto por el wrapper de Catalunya.
 */
export class ErrorFormato extends Error {
  /**
   * Crea una instancia de ErrorFormato.
   * @param {string} codigo - Código identificador del error (p. ej. 'CONTENIDO_VACIO', 'FORMATO_INVALIDO', 'ESTRUCTURA_INVALIDA').
   * @param {string} mensaje - Mensaje descriptivo del error.
   * @param {Record<string, unknown>} [detalles] - Detalles adicionales opcionales (línea, columna, índice, etc.).
   */
  constructor(codigo, mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

/**
 * Construye una instancia configurada de `XMLParser` preservando atributos
 * y manteniendo los valores de etiqueta como texto sin conversión automática de tipos.
 *
 * @returns {import('fast-xml-parser').XMLParser} Parser XML configurado.
 */
function crearParser() {
  return new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
  });
}

/**
 * Comprueba que un elemento `<entitat>` parseado sea un objeto plano y contenga
 * al menos una de las etiquetas esperadas del esquema de Catalunya.
 *
 * @param {unknown} item - Elemento parseado a verificar.
 * @returns {boolean} `true` si el registro cumple el criterio mínimo de estructura.
 */
function esRegistroValido(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  return CAMPOS_ESPERADOS.some(campo => Object.prototype.hasOwnProperty.call(item, campo));
}

/**
 * Valida un documento XML crudo procedente de la fuente de Catalunya (CAT)
 * y lo convierte en un objeto JSON estructurado con los registros sin transformar.
 *
 * @param {string|Buffer} contenido - Documento XML en texto UTF-8 o Buffer.
 * @returns {{ fuente: 'CAT', formato_entrada: 'XML', total: number, registros: Array<Record<string, unknown>> }}
 *   Objeto con metadatos de la fuente y la lista de entidades extraídas de `<registre_ongd><entitat>`.
 * @throws {ErrorFormato} Si el XML está vacío, mal formado o carece de la estructura `<registre_ongd><entitat>`.
 */
export function convertirCAT(contenido) {
  // 1. Validación inicial de presencia del contenido.
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido XML está vacío.');
  }

  // 2. Conversión segura a texto UTF-8.
  let texto;
  if (Buffer.isBuffer(contenido)) {
    texto = contenido.toString('utf8');
  } else if (typeof contenido === 'string') {
    texto = contenido;
  } else {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El contenido debe ser una cadena de texto o un Buffer XML.');
  }

  // 3. Eliminación de posible BOM UTF-8 y rechazo de cadenas vacías.
  const xml = texto.replace(/^\uFEFF/, '');
  if (xml.trim() === '') {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido XML está vacío.');
  }

  // 4. Validación sintáctica estricta del XML antes de intentar parsearlo.
  const validacion = XMLValidator.validate(xml);
  if (validacion !== true) {
    const err = validacion?.err ?? {};
    const ubicacion = err.line ? ` (línea ${err.line}${err.col ? `, columna ${err.col}` : ''})` : '';
    const detalleMsg = err.msg ? `: ${err.msg}` : '';
    throw new ErrorFormato(
      'FORMATO_INVALIDO',
      `El XML no está bien formado${ubicacion}${detalleMsg}`,
      {
        ...(err.code !== undefined ? { codigo_xml: err.code } : {}),
        ...(err.line !== undefined ? { linea: err.line } : {}),
        ...(err.col !== undefined ? { columna: err.col } : {}),
      }
    );
  }

  // 5. Parseo del XML validado a objetos JavaScript.
  let parsed;
  try {
    parsed = crearParser().parse(xml);
  } catch (e) {
    throw new ErrorFormato('FORMATO_INVALIDO', `No se pudo analizar el XML: ${e.message}`);
  }

  // 6. Extracción del nodo raíz `<registre_ongd>` y sus hijos `<entitat>`.
  const bruto = parsed?.registre_ongd?.entitat;
  if (bruto === undefined || bruto === null || bruto === '') {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'El XML debe contener etiquetas <entitat> dentro del elemento raíz <registre_ongd>.'
    );
  }

  // 7. Normalización a array cuando `<registre_ongd>` contiene un único `<entitat>`.
  const registros = Array.isArray(bruto) ? bruto : [bruto];
  if (registros.length === 0) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'No se encontró ningún elemento <entitat> en <registre_ongd>.'
    );
  }

  // 8. Validación de que cada `<entitat>` incluya al menos un campo esperado.
  for (let i = 0; i < registros.length; i += 1) {
    if (!esRegistroValido(registros[i])) {
      throw new ErrorFormato(
        'ESTRUCTURA_INVALIDA',
        `El elemento <entitat> en la posición ${i} no contiene etiquetas de entidad esperadas.`,
        { indice: i }
      );
    }
  }

  // 9. Devolución de la estructura estándar del wrapper.
  return {
    fuente: 'CAT',
    formato_entrada: 'XML',
    total: registros.length,
    registros,
  };
}
