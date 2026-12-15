// Wrapper de entrada para el registro de Canarias (CAN): valida el JSON crudo sin aplicar reglas de negocio.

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

export class ErrorFormato extends Error {
  constructor(codigo, mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

export function convertirCAN(contenido) {
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido de entrada está vacío.');
  }

  let texto;
  if (Buffer.isBuffer(contenido)) {
    texto = contenido.toString('utf8');
  } else if (typeof contenido === 'string') {
    texto = contenido;
  } else {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El contenido debe ser una cadena de texto o un Buffer UTF-8.');
  }

  const limpio = texto.replace(/^\uFEFF/, '');
  if (!limpio.trim()) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido JSON de Canarias está vacío.');
  }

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

  if (!Array.isArray(registros)) {
    throw new ErrorFormato('ESTRUCTURA_INVALIDA', 'El JSON de Canarias debe tener un array como raíz.');
  }

  if (registros.length === 0) {
    throw new ErrorFormato('ESTRUCTURA_INVALIDA', 'El array JSON de Canarias no puede estar vacío.');
  }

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

  return {
    fuente: 'CAN',
    formato_entrada: 'JSON',
    total: registros.length,
    registros,
  };
}
