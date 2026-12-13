// Configuración de la API de carga. Lee .env (si existe) sin dependencias; las variables de entorno mandan.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAIZ = fileURLToPath(new URL('../', import.meta.url));

function leerEnv(ruta) {
  const salida = {};
  if (!fs.existsSync(ruta)) return salida;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m && !linea.trim().startsWith('#')) salida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return salida;
}

export function cargarConfig(env = process.env) {
  const fichero = leerEnv(path.join(RAIZ, '.env'));
  const valor = nombre => (env[nombre] ?? fichero[nombre] ?? '').trim();
  return {
    puerto: Number(valor('PORT') || 3000),
    supabaseUrl: valor('SUPABASE_URL').replace(/\/+$/, ''),
    supabaseClave: valor('SUPABASE_SERVICE_ROLE_KEY'),
    localDbFile: valor('LOCAL_DB_FILE') ? path.resolve(RAIZ, valor('LOCAL_DB_FILE')) : '',
    dirDatos: path.resolve(RAIZ, valor('DATA_DIR') || 'data/input'),
    dirSalida: path.resolve(RAIZ, valor('OUTPUT_DIR') || 'data/output/entrega'),
    geocodificarLocalizacion: valor('GEOCODIFICAR_LOCALIZACION') !== '0',
    usarWrappers: valor('USAR_WRAPPERS') !== '0',
    wrapperUrls: {
      CAN: valor('WRAPPER_CAN_URL') || 'http://127.0.0.1:3002/api/wrapper/can',
      CAT: valor('WRAPPER_CAT_URL') || 'http://127.0.0.1:3003/api/wrapper/cat',
      CV: valor('WRAPPER_CV_URL') || 'http://127.0.0.1:3004/api/wrapper/cv',
    },
    maxBytes: 10 * 1024 * 1024,
  };
}
