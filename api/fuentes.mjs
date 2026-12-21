/**
 * Registro centralizado de fuentes de datos regionales (Catalunya, Comunitat Valenciana y Canarias).
 *
 * Define los metadatos de formato, el fichero de entrada por defecto y la función
 * extractora asociada a cada comunidad autónoma.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { extraerCV } from '../extractors/valenciana/extractor.mjs';
import { extraerCAN } from '../extractors/canarias/extractor.mjs';

// Permite importar el extractor de Catalunya, que está escrito en CommonJS (.js).
const require = createRequire(import.meta.url);

/** Catálogo de fuentes soportadas por la API de Carga. */
export const FUENTES = [
  {
    id: 'CAT', nombre: 'Catalunya', formato: 'XML', extension: '.xml',
    contentType: 'application/xml',
    archivoPorDefecto: 'Entitats_ONGD_pretty.xml',
    extraer: async (entrada, opciones = {}) => require('../extractors/catalunya/extractor.js').extraerCAT(entrada, opciones),
  },
  {
    id: 'CV', nombre: 'Comunitat Valenciana', formato: 'CSV', extension: '.csv',
    contentType: 'text/csv',
    archivoPorDefecto: 'entidades_CV.csv',
    extraer: async (entrada, opciones = {}) => extraerCV(entrada, opciones),
  },
  {
    id: 'CAN', nombre: 'Canarias', formato: 'JSON', extension: '.json',
    contentType: 'application/json',
    archivoPorDefecto: 'datos-abiertos-csv-segundo-trimestre26.json',
    // La API pasa las opciones de geolocalización durante la carga.
    extraer: async (entrada, opciones = {}) => extraerCAN(entrada, opciones),
  },
];

/**
 * Busca la definición de una fuente a partir de su identificador (`CAT`, `CV`, `CAN`).
 *
 * @param {string} id Identificador de la fuente.
 * @returns {object|undefined} Descriptor de la fuente o `undefined` si no existe.
 */
export const fuentePorId = id => FUENTES.find(f => f.id === id);

/**
 * Devuelve la información pública de todas las fuentes registradas, comprobando si su
 * archivo de datos por defecto existe en disco.
 *
 * @param {string} dirDatos Directorio donde residen los ficheros de entrada por defecto.
 * @returns {Array<object>} Lista de descriptores listos para serializar en `GET /api/fuentes`.
 */
export function describirFuentes(dirDatos) {
  return FUENTES.map(f => ({
    id: f.id, nombre: f.nombre, formato: f.formato,
    contentType: f.contentType,
    disponible: typeof f.extraer === 'function',
    motivo: f.motivoNoDisponible ?? null,
    archivoPorDefecto: f.archivoPorDefecto,
    hayArchivoPorDefecto: fs.existsSync(path.join(dirDatos, f.archivoPorDefecto)),
  }));
}

/**
 * Lee el fichero de entrada por defecto de una fuente eliminando un posible BOM UTF-8 inicial.
 *
 * @param {object} fuente Descriptor de la fuente obtenido de `FUENTES`.
 * @param {string} dirDatos Directorio base de datos de entrada.
 * @returns {string} Contenido textual del fichero listo para enviar al wrapper o extractor.
 * @throws {Error} Si el fichero por defecto no existe en `dirDatos`.
 */
export function leerArchivoPorDefecto(fuente, dirDatos) {
  const ruta = path.join(dirDatos, fuente.archivoPorDefecto);
  if (!fs.existsSync(ruta)) throw new Error(`No se encuentra el archivo de datos "${fuente.archivoPorDefecto}" en la carpeta de datos.`);
  return fs.readFileSync(ruta, 'utf8').replace(/^﻿/, '');
}
