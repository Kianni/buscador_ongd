/**
 * Configuración de la API de Búsqueda.
 *
 * Lee las variables desde el fichero `.env` de la raíz del proyecto (si existe) sin
 * dependencias externas; las variables de entorno del proceso tienen siempre prioridad.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Ruta absoluta al directorio raíz del proyecto. */
export const RAIZ = fileURLToPath(new URL('../', import.meta.url));

/**
 * Parsea un fichero `.env` simple en pares clave-valor ignorando comentarios `#`.
 *
 * @param {string} ruta Ruta absoluta al fichero `.env`.
 * @returns {Record<string, string>} Variables leídas del archivo.
 */
function leerEnv(ruta) {
  const salida = {};
  if (!fs.existsSync(ruta)) return salida;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m && !linea.trim().startsWith('#')) salida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return salida;
}

/**
 * Construye el objeto de configuración efectivo de la API de Búsqueda.
 * Respeta el orden de prioridad de puertos: `API_BUSQUEDA_PORT > BUSQUEDA_PORT > PORT > 3001`.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env] Variables de entorno del proceso.
 * @returns {{puerto: number, supabaseUrl: string, supabaseClave: string, localDbFile: string}} Configuración normalizada.
 */
export function cargarConfig(env = process.env) {
  const fichero = leerEnv(path.join(RAIZ, '.env'));
  const valor = nombre => (env[nombre] ?? fichero[nombre] ?? '').trim();
  const puertoRaw = valor('API_BUSQUEDA_PORT') || valor('BUSQUEDA_PORT') || valor('PORT') || '3001';
  const puerto = Number(puertoRaw);

  return {
    puerto: Number.isInteger(puerto) && puerto >= 0 && puerto <= 65535 ? puerto : 3001,
    supabaseUrl: valor('SUPABASE_URL').replace(/\/+$/, ''),
    supabaseClave: valor('SUPABASE_SERVICE_ROLE_KEY'),
    localDbFile: valor('LOCAL_DB_FILE') ? path.resolve(RAIZ, valor('LOCAL_DB_FILE')) : '',
  };
}
