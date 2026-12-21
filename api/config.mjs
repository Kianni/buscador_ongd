/**
 * Configuración de la API de Carga.
 *
 * Lee las variables de configuración desde el fichero `.env` de la raíz del proyecto
 * (si existe) sin dependencias externas, dando prioridad siempre a las variables de
 * entorno del proceso (`process.env`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Ruta absoluta al directorio raíz del proyecto. */
export const RAIZ = fileURLToPath(new URL('../', import.meta.url));

/**
 * Parsea un fichero `.env` simple en pares clave-valor.
 * Ignora líneas vacías o comentarios que comiencen por `#` y elimina comillas envolventes.
 *
 * @param {string} ruta Ruta absoluta al fichero `.env`.
 * @returns {Record<string, string>} Mapa con las variables leídas (objeto vacío si no existe el fichero).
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
 * Construye el objeto de configuración efectivo de la API de Carga.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env] Variables de entorno a consultar con prioridad sobre `.env`.
 * @returns {object} Configuración normalizada (puerto, credenciales de almacenamiento, rutas, wrappers y límite de tamaño).
 */
export function cargarConfig(env = process.env) {
  const fichero = leerEnv(path.join(RAIZ, '.env'));
  // Prioriza el entorno del sistema operativo frente al archivo .env local.
  const valor = nombre => (env[nombre] ?? fichero[nombre] ?? '').trim();
  return {
    puerto: Number(valor('PORT') || 3000),
    supabaseUrl: valor('SUPABASE_URL').replace(/\/+$/, ''),
    supabaseClave: valor('SUPABASE_SERVICE_ROLE_KEY'),
    localDbFile: valor('LOCAL_DB_FILE') ? path.resolve(RAIZ, valor('LOCAL_DB_FILE')) : '',
    dirDatos: path.resolve(RAIZ, valor('DATA_DIR') || 'data/input'),
    dirSalida: path.resolve(RAIZ, valor('OUTPUT_DIR') || 'data/output/entrega'),
    // Por defecto la geocodificación y el uso de wrappers HTTP están activos salvo que se indiquen con '0'.
    geocodificarLocalizacion: valor('GEOCODIFICAR_LOCALIZACION') !== '0',
    usarWrappers: valor('USAR_WRAPPERS') !== '0',
    wrapperUrls: {
      CAN: valor('WRAPPER_CAN_URL') || 'http://127.0.0.1:3002/api/wrapper/can',
      CAT: valor('WRAPPER_CAT_URL') || 'http://127.0.0.1:3003/api/wrapper/cat',
      CV: valor('WRAPPER_CV_URL') || 'http://127.0.0.1:3004/api/wrapper/cv',
    },
    // Tamaño máximo admitido para el cuerpo JSON de las peticiones HTTP (10 MiB).
    maxBytes: 10 * 1024 * 1024,
  };
}
