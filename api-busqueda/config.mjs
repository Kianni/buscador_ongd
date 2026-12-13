// Configuración de la API de Búsqueda. Lee .env (si existe) sin dependencias; las variables de entorno mandan.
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
  const puertoRaw = valor('API_BUSQUEDA_PORT') || valor('BUSQUEDA_PORT') || valor('PORT') || '3001';
  const puerto = Number(puertoRaw);

  return {
    puerto: Number.isInteger(puerto) && puerto >= 0 && puerto <= 65535 ? puerto : 3001,
    supabaseUrl: valor('SUPABASE_URL').replace(/\/+$/, ''),
    supabaseClave: valor('SUPABASE_SERVICE_ROLE_KEY'),
    localDbFile: valor('LOCAL_DB_FILE') ? path.resolve(RAIZ, valor('LOCAL_DB_FILE')) : '',
  };
}
