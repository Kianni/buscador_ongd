/**
 * @fileoverview Wrapper de entrada para el registro de Canarias (CAN).
 * Valida la estructura sintáctica y de esquema mínima del JSON crudo de entrada
 * sin aplicar reglas de negocio ni normalización de dominio.
 */

/**
 * Conjunto de nombres de campo reconocidos en el esquema crudo de Canarias.
 * Un registro se considera estructuralmente válido si contiene al menos uno de estos campos.
 * @type {Set<string>}
 */
export const CAMPOS_ESQUEMA_CAN = new Set([
  'nif',
  'denominacion',
  'numero_registro',
  'direccion_tipo_via',
  'direccion_nombre_via',
  'direccion_numero',
  'direccion_complemento',
  'direccion_provincia_id',
  'direccion_provincia_nombre',
  'direccion_municipio_id',
  'direccion_municipio_nombre',
  'direccion_isla_id',
  'direccion_isla_nombre',
  'telefono_1',
  'telefono_2',
  'pagina_web',
  'area_id',
  'area_nombre',
  'subarea_id',
  'subarea_nombre',
]);

/**
 * Error de validación de formato o estructura devuelto por el wrapper de Canarias.
 */
export class ErrorFormato extends Error {
  /**
   * Crea una instancia de ErrorFormato.
   * @param {string} codigo - Código identificador del error (p. ej. 'CONTENIDO_VACIO', 'FORMATO_INVALIDO', 'ESTRUCTURA_INVALIDA').
   * @param {string} mensaje - Descripción legible del error ocurrido.
   * @param {Record<string, unknown>} [detalles] - Metadatos adicionales opcionales (índice de fila, causa de parseo, etc.).
   */
  constructor(codigo, mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

/**
 * Valida un contenido JSON crudo procedente de la fuente de Canarias (CAN)
 * y lo envuelve en la respuesta estructurada estándar del wrapper.
 *
 * @param {string|Buffer} contenido - Contenido JSON en texto UTF-8 o Buffer.
 * @returns {{ fuente: 'CAN', formato_entrada: 'JSON', total: number, registros: Array<Record<string, unknown>> }}
 *   Objeto con metadatos de la fuente y el array de registros crudos validados.
 * @throws {ErrorFormato} Si el contenido está vacío, no es UTF-8/string, tiene sintaxis JSON inválida o no cumple la estructura esperada.
 */
export function convertirCAN(contenido) {
  // 1. Comprobación de presencia del parámetro de entrada.
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido de entrada está vacío.');
  }

  // 2. Conversión segura a cadena de texto UTF-8.
  let texto;
  if (Buffer.isBuffer(contenido)) {
    texto = contenido.toString('utf8');
  } else if (typeof contenido === 'string') {
    texto = contenido;
  } else {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El contenido debe ser una cadena de texto o un Buffer UTF-8.');
  }

  // 3. Eliminación de posible marca BOM UTF-8 y validación de contenido no vacío.
  const limpio = texto.replace(/^\uFEFF/, '');
  if (!limpio.trim()) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido JSON de Canarias está vacío.');
  }

  // 4. Análisis sintáctico del JSON capturando errores de parseo.
  let registros;
  try {
    registros = JSON.parse(limpio);
  } catch (error) {
    throw new ErrorFormato(
      'FORMATO_INVALIDO',
      'El contenido no es un JSON sintácticamente válido.',
      { causa: error.message },
    );
  }

  // 5. Validación de la estructura raíz: debe ser un array no vacío.
  if (!Array.isArray(registros)) {
    throw new ErrorFormato('ESTRUCTURA_INVALIDA', 'El JSON de Canarias debe tener un array como raíz.');
  }

  if (registros.length === 0) {
    throw new ErrorFormato('ESTRUCTURA_INVALIDA', 'El array JSON de Canarias no puede estar vacío.');
  }

  // 6. Validación por registro: cada elemento debe ser un objeto plano con al menos un campo del esquema CAN.
  for (let indice = 0; indice < registros.length; indice++) {
    const fila = registros[indice];
    if (fila === null || typeof fila !== 'object' || Array.isArray(fila)) {
      throw new ErrorFormato(
        'ESTRUCTURA_INVALIDA',
        `El registro en el índice ${indice} debe ser un objeto JSON plano.`,
        { indice },
      );
    }

    const claves = Object.keys(fila);
    const tieneCampoCanarias = claves.some(clave => CAMPOS_ESQUEMA_CAN.has(clave));
    if (!tieneCampoCanarias) {
      throw new ErrorFormato(
        'ESTRUCTURA_INVALIDA',
        `El registro en el índice ${indice} no contiene ningún campo del esquema de Canarias.`,
        { indice },
      );
    }
  }

  // 7. Devolución del envoltorio estándar sin alterar los registros originales.
  return {
    fuente: 'CAN',
    formato_entrada: 'JSON',
    total: registros.length,
    registros,
  };
}
