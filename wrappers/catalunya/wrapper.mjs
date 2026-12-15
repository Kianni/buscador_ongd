// Wrapper de Catalunya (CAT): valida el XML crudo y lo transforma a JSON estructurado sin aplicar reglas de negocio.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../extractors/catalunya/package.json', import.meta.url));
const { XMLParser, XMLValidator } = require('fast-xml-parser');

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

export class ErrorFormato extends Error {
  constructor(codigo, mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorFormato';
    this.codigo = codigo;
    if (detalles !== undefined) this.detalles = detalles;
  }
}

function crearParser() {
  return new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
  });
}

function esRegistroValido(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  return CAMPOS_ESPERADOS.some(campo => Object.prototype.hasOwnProperty.call(item, campo));
}

export function convertirCAT(contenido) {
  if (contenido === null || contenido === undefined) {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido XML está vacío.');
  }

  let texto;
  if (Buffer.isBuffer(contenido)) {
    texto = contenido.toString('utf8');
  } else if (typeof contenido === 'string') {
    texto = contenido;
  } else {
    throw new ErrorFormato('FORMATO_INVALIDO', 'El contenido debe ser una cadena de texto o un Buffer XML.');
  }

  const xml = texto.replace(/^\uFEFF/, '');
  if (xml.trim() === '') {
    throw new ErrorFormato('CONTENIDO_VACIO', 'El contenido XML está vacío.');
  }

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

  let parsed;
  try {
    parsed = crearParser().parse(xml);
  } catch (e) {
    throw new ErrorFormato('FORMATO_INVALIDO', `No se pudo analizar el XML: ${e.message}`);
  }

  const bruto = parsed?.registre_ongd?.entitat;
  if (bruto === undefined || bruto === null || bruto === '') {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'El XML debe contener etiquetas <entitat> dentro del elemento raíz <registre_ongd>.'
    );
  }

  const registros = Array.isArray(bruto) ? bruto : [bruto];
  if (registros.length === 0) {
    throw new ErrorFormato(
      'ESTRUCTURA_INVALIDA',
      'No se encontró ningún elemento <entitat> en <registre_ongd>.'
    );
  }

  for (let i = 0; i < registros.length; i += 1) {
    if (!esRegistroValido(registros[i])) {
      throw new ErrorFormato(
        'ESTRUCTURA_INVALIDA',
        `El elemento <entitat> en la posición ${i} no contiene etiquetas de entidad esperadas.`,
        { indice: i }
      );
    }
  }

  return {
    fuente: 'CAT',
    formato_entrada: 'XML',
    total: registros.length,
    registros,
  };
}
