// Wrapper de la Comunitat Valenciana (CV): valida y convierte CSV crudo a JSON estructurado.
// No aplica reglas de negocio ni transformaciones de dominio: preserva los valores tal cual.

export class ErrorFormato extends Error {
  constructor(codigo, mensaje, detalles) {
    super(mensaje ?? codigo);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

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
 * Parsea un texto CSV siguiendo RFC-4180 (comas, comillas escapadas "",
 * saltos de línea dentro de campos entrecomillados, CRLF/LF y BOM UTF-8).
 */
export function parseCsv(texto) {
  const cadena = (Buffer.isBuffer(texto) ? texto.toString('utf8') : String(texto)).replace(/^\uFEFF/, '');

  const filas = [];
  let fila = [];
  let campo = '';
  let entreComillas = false;

  const cerrarCampo = () => {
    fila.push(campo);
    campo = '';
  };

  const cerrarFila = () => {
    cerrarCampo();
    if (fila.some(valor => valor.trim() !== '')) {
      filas.push(fila);
    }
    fila = [];
  };

  for (let i = 0; i < cadena.length; i++) {
    const c = cadena[i];

    if (entreComillas) {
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
      if (c === '\r' && cadena[i + 1] === '\n') {
        i++;
      }
      cerrarFila();
    } else {
      campo += c;
    }
  }

  if (entreComillas) {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El CSV tiene comillas sin cerrar.');
  }

  if (campo !== '' || fila.length) {
    cerrarFila();
  }

  return filas;
}

/**
 * Valida la estructura del CSV de Comunitat Valenciana y devuelve los registros crudos en JSON.
 */
export function convertirCV(contenido) {
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido CSV está vacío.');
  }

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

  const filas = parseCsv(texto);

  if (filas.length < 2) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'El CSV debe incluir una fila de cabecera y al menos una fila de datos.'
    );
  }

  const [cabecera, ...filasDatos] = filas;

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

  return {
    fuente: 'CV',
    formato_entrada: 'CSV',
    total: registros.length,
    registros,
  };
}
