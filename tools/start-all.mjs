// Arranca simultáneamente las 5 APIs independientes de la 2ª entrega:
//   1. Wrapper Canarias (CAN)             -> http://127.0.0.1:3002
//   2. Wrapper Catalunya (CAT)            -> http://127.0.0.1:3003
//   3. Wrapper Comunitat Valenciana (CV)  -> http://127.0.0.1:3004
//   4. API de Búsqueda                    -> http://127.0.0.1:3001
//   5. API de Carga                       -> http://127.0.0.1:3000
//   6. Frontend (Carga + Búsqueda)        -> http://127.0.0.1:8080
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../', import.meta.url));

function leerEnv(ruta) {
  const salida = {};
  if (!fs.existsSync(ruta)) return salida;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m && !linea.trim().startsWith('#')) salida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return salida;
}

const archivoEnv = leerEnv(path.join(RAIZ, '.env'));
const envValor = nombre => (process.env[nombre] ?? archivoEnv[nombre] ?? '').trim();

const puertoCarga = Number(envValor('PORT') || 3000);
const puertoBusqueda = Number(envValor('API_BUSQUEDA_PORT') || envValor('BUSQUEDA_PORT') || 3001);
const puertoCan = Number(envValor('WRAPPER_CAN_PORT') || 3002);
const puertoCat = Number(envValor('WRAPPER_CAT_PORT') || 3003);
const puertoCv = Number(envValor('WRAPPER_CV_PORT') || 3004);
const puertoFrontend = Number(envValor('FRONTEND_PORT') || envValor('WEB_PORT') || 8080);

const usaSupabase = Boolean(envValor('SUPABASE_URL') && envValor('SUPABASE_SERVICE_ROLE_KEY'));
const localDbFile = usaSupabase
  ? ''
  : path.resolve(RAIZ, envValor('LOCAL_DB_FILE') || 'data/output/almacen-local.json');

const envComun = {
  ...process.env,
  ...(localDbFile ? { LOCAL_DB_FILE: localDbFile } : {}),
  WRAPPER_CAN_URL: envValor('WRAPPER_CAN_URL') || `http://127.0.0.1:${puertoCan}/api/wrapper/can`,
  WRAPPER_CAT_URL: envValor('WRAPPER_CAT_URL') || `http://127.0.0.1:${puertoCat}/api/wrapper/cat`,
  WRAPPER_CV_URL: envValor('WRAPPER_CV_URL') || `http://127.0.0.1:${puertoCv}/api/wrapper/cv`,
};

const SERVICIOS = [
  { nombre: 'wrapper-can', script: 'wrappers/canarias/server.mjs', puerto: puertoCan, env: { WRAPPER_CAN_PORT: String(puertoCan) } },
  { nombre: 'wrapper-cat', script: 'wrappers/catalunya/server.mjs', puerto: puertoCat, env: { WRAPPER_CAT_PORT: String(puertoCat) } },
  { nombre: 'wrapper-cv', script: 'wrappers/valenciana/server.mjs', puerto: puertoCv, env: { WRAPPER_CV_PORT: String(puertoCv) } },
  { nombre: 'api-busqueda', script: 'api-busqueda/server.mjs', puerto: puertoBusqueda, env: { API_BUSQUEDA_PORT: String(puertoBusqueda) } },
  { nombre: 'api-carga', script: 'api/server.mjs', puerto: puertoCarga, env: { PORT: String(puertoCarga) } },
  {
    nombre: 'frontend',
    script: 'web/server.mjs',
    puerto: puertoFrontend,
    env: {
      FRONTEND_PORT: String(puertoFrontend),
      API_CARGA_URL: `http://127.0.0.1:${puertoCarga}`,
      API_BUSQUEDA_URL: `http://127.0.0.1:${puertoBusqueda}`,
    },
  },
];

const hijos = [];
let cerrando = false;

function cerrarTodo(codigo = 0) {
  if (cerrando) return;
  cerrando = true;
  for (const hijo of hijos) {
    if (!hijo.killed) hijo.kill('SIGTERM');
  }
  setTimeout(() => process.exit(codigo), 150);
}

process.on('SIGINT', () => cerrarTodo(0));
process.on('SIGTERM', () => cerrarTodo(0));

for (const s of SERVICIOS) {
  const hijo = spawn(process.execPath, [path.join(RAIZ, s.script)], {
    cwd: RAIZ,
    env: { ...envComun, ...s.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hijo.stdout.on('data', chunk => process.stdout.write(`[${s.nombre}] ${chunk}`));
  hijo.stderr.on('data', chunk => process.stderr.write(`[${s.nombre}] ${chunk}`));
  hijo.on('exit', (code, signal) => {
    if (!cerrando) {
      console.error(`[${s.nombre}] finalizó inesperadamente (code=${code}, signal=${signal})`);
      cerrarTodo(code || 1);
    }
  });
  hijos.push(hijo);
}

async function esperarHealth(servicio, intentos = 40) {
  const url = `http://127.0.0.1:${servicio.puerto}/health`;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { /* todavía arrancando */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`El servicio ${servicio.nombre} no respondió en ${url}`);
}

try {
  await Promise.all(SERVICIOS.map(s => esperarHealth(s)));
  console.log('\n=== 5 APIs + Frontend independiente en ejecución ===');
  console.log(`Frontend Carga:      http://127.0.0.1:${puertoFrontend}/carga`);
  console.log(`Frontend Búsqueda:   http://127.0.0.1:${puertoFrontend}/busqueda`);
  console.log(`OpenAPI Carga:       http://127.0.0.1:${puertoCarga}/docs`);
  console.log(`OpenAPI Búsqueda:    http://127.0.0.1:${puertoBusqueda}/docs`);
  console.log(`OpenAPI Wrapper CAN: http://127.0.0.1:${puertoCan}/docs`);
  console.log(`OpenAPI Wrapper CAT: http://127.0.0.1:${puertoCat}/docs`);
  console.log(`OpenAPI Wrapper CV:  http://127.0.0.1:${puertoCv}/docs`);
  console.log(`Almacén activo:      ${usaSupabase ? `Supabase (${envValor('SUPABASE_URL')})` : `Archivo local compartido (${localDbFile})`}`);
  console.log('Pulse Ctrl+C para detener los 5 servicios.\n');
} catch (e) {
  console.error(e.message);
  cerrarTodo(1);
}
