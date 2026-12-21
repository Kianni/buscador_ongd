/**
 * @fileoverview Wrapper de la Comunitat Valenciana (CV).
 * Valida y convierte CSV crudo a JSON estructurado siguiendo RFC-4180.
 * No aplica reglas de negocio ni transformaciones de dominio: preserva los valores tal cual.
 */

/**
 * Error de validación de formato o estructura CSV devuelto por el wrapper de Comunitat Valenciana.
 */
export class ErrorFormato extends Error {
  /**
   * Crea una instancia de ErrorFormato.
   * @param {string} codigo - Código identificador del error (p. ej. 'CONTENIDO_VACIO', 'FORMATO_INVALIDO', 'ESTRUCTURA_INVALIDA').
   * @param {string} [mensaje] - Descripción del error; si se omite, se usa `codigo`.
   * @param {Record<string, unknown>} [detalles] - Datos adicionales opcionales (fila, columnas faltantes/duplicadas, etc.).
   */
  constructor(codigo, mensaje, detalles) {
    super(mensaje ?? codigo);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

/**
 * Lista inmutable de columnas obligatorias que debe contener la cabecera del CSV de Comunitat Valenciana.
 * @type {readonly string[]}
 */
export const COLUMNAS_OBLIGATORIAS = Object.freeze([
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
]);

/**
 * Parsea un texto CSV siguiendo RFC-4180 (comas, comillas escapadas `""`,
 * saltos de línea dentro de campos entrecomillados, CRLF/LF y BOM UTF-8).
 *
 * @param {string|Buffer} texto - Contenido CSV en texto o Buffer UTF-8.
 * @returns {string[][]} Matriz de filas y columnas extraídas del CSV (omitiendo filas completamente en blanco).
 * @throws {ErrorFormato} Si existen comillas sin cerrar al finalizar el texto.
 */
export function parseCsv(texto) {
  // Normaliza Buffer a string UTF-8 y elimina un posible BOM inicial.
  const cadena = (Buffer.isBuffer(texto) ? texto.toString('utf8') : String(texto)).replace(/^\uFEFF/, '');

  const filas = [];
  let fila = [];
  let campo = '';
  let entreComillas = false;

  /** Cierra el campo actual y lo añade a la fila en curso. */
  const cerrarCampo = () => {
    fila.push(campo);
    campo = '';
  };

  /** Cierra la fila en curso y la registra solo si contiene algún valor no vacío. */
  const cerrarFila = () => {
    cerrarCampo();
    if (fila.some(valor => valor.trim() !== '')) {
      filas.push(fila);
    }
    fila = [];
  };

  // Máquina de estados carácter a carácter para respetar comillas y saltos de línea internos.
  for (let i = 0; i < cadena.length; i++) {
    const c = cadena[i];

    if (entreComillas) {
      // Comilla doble escapada ("") -> comilla literal dentro del campo.
      if (c === '"' && cadena[i + 1] === '"') {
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
      // Consume el par CRLF completo como un único salto de línea.
      if (c === '\r' && cadena[i + 1] === '\n') {
        i++;
      }
      cerrarFila();
    } else {
      campo += c;
    }
  }

  // Si al terminar el archivo sigue abierto un campo entrecomillado, el CSV es inválido.
  if (entreComillas) {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El CSV tiene comillas sin cerrar.');
  }

  // Añade la última fila si no terminaba en salto de línea.
  if (campo !== '' || fila.length) {
    cerrarFila();
  }

  return filas;
}

/**
 * Valida la estructura del CSV de Comunitat Valenciana y devuelve los registros crudos en JSON.
 *
 * @param {string|Buffer} contenido - Contenido CSV en texto UTF-8 o Buffer.
 * @returns {{ fuente: 'CV', formato_entrada: 'CSV', total: number, registros: Array<Record<string, string>> }}
 *   Objeto con metadatos de la fuente y un array de registros mapeados por nombre de columna.
 * @throws {ErrorFormato} Si el CSV está vacío, tiene comillas sin cerrar, carece de cabecera/datos,
 *   presenta columnas vacías/duplicadas/faltantes o filas con distinto número de columnas que la cabecera.
 */
export function convertirCV(contenido) {
  // 1. Comprobación de presencia del parámetro de entrada.
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido CSV está vacío.');
  }

  // 2. Conversión segura a texto UTF-8 y limpieza de BOM / espacios.
  let texto;
  if (Buffer.isBuffer(contenido)) {
    texto = contenido.toString('utf8');
  } else if (typeof contenido === 'string') {
    texto = contenido;
  } else {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El contenido CSV debe ser una cadena de texto o un Buffer.');
  }

  texto = texto.replace(/^\uFEFF/, '');

  if (texto.trim() === '') {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido CSV está vacío.');
  }

  // 3. Parseo RFC-4180 y comprobación de que existan al menos cabecera y una fila de datos.
  const filas = parseCsv(texto);

  if (filas.length < 2) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'El CSV debe incluir una fila de cabecera y al menos una fila de datos.'
    );
  }

  const [cabecera, ...filasDatos] = filas;

  // 4. Validación de la cabecera: sin nombres vacíos, sin duplicados y con todas las columnas obligatorias.
  if (cabecera.some(columna => columna.trim() === '')) {
    throw new ErrorFormato('ESTRUCTURA_INVALIDA', 'La cabecera del CSV contiene nombres de columna vacíos.');
  }

  const vistas = new Set();
  const duplicadas = [];
  for (const columna of cabecera) {
    if (vistas.has(columna)) {
      if (!duplicadas.includes(columna)) duplicadas.push(columna);
    } else {
      vistas.add(columna);
    }
  }
  if (duplicadas.length > 0) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      `La cabecera del CSV contiene columnas duplicadas: ${duplicadas.join(', ')}.`,
      { columnas_duplicadas: duplicadas }
    );
  }

  const faltantes = COLUMNAS_OBLIGATORIAS.filter(columna => !vistas.has(columna));
  if (faltantes.length > 0) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      `Faltan columnas obligatorias en la cabecera del CSV: ${faltantes.join(', ')}.`,
      { columnas_faltantes: faltantes }
    );
  }

  // 5. Transformación de cada fila de datos en un objeto { columna: valor } validando su aridad.
  const registros = filasDatos.map((valores, indice) => {
    const numeroFila = indice + 2;
    if (valores.length !== cabecera.length) {
      throw new ErrorFormato(
        'FORMATO_INVALIDO',
        `La fila ${numeroFila} tiene ${valores.length} columnas y se esperaban ${cabecera.length}.`,
        { fila: numeroFila, esperadas: cabecera.length, recibidas: valores.length }
      );
    }
    return Object.fromEntries(cabecera.map((columna, i) => [columna, valores[i]]));
  });

  // 6. Devolución del envoltorio estándar del wrapper.
  return {
    fuente: 'CV',
    formato_entrada: 'CSV',
    total: registros.length,
    registros,
  };
}
