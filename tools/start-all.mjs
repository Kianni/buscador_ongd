/**
 * @fileoverview Orquestador de desarrollo que arranca simultáneamente las 5 APIs
 * independientes y el servidor frontend de la 2ª entrega, esperando a que todos
 * respondan en su endpoint `/health` antes de mostrar el resumen de URLs:
 *   1. Wrapper Canarias (CAN)             -> http://127.0.0.1:3002
 *   2. Wrapper Catalunya (CAT)            -> http://127.0.0.1:3003
 *   3. Wrapper Comunitat Valenciana (CV)  -> http://127.0.0.1:3004
 *   4. API de Búsqueda                    -> http://127.0.0.1:3001
 *   5. API de Carga                       -> http://127.0.0.1:3000
 *   6. Frontend (Carga + Búsqueda)        -> http://127.0.0.1:8080
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Ruta absoluta a la raíz del repositorio. */
const RAIZ = fileURLToPath(new URL('../', import.meta.url));

/**
 * Parsea un archivo `.env` sencillo (pares `CLAVE=valor`), ignorando comentarios
 * y eliminando comillas envolventes.
 *
 * @param {string} ruta - Ruta al archivo `.env`.
 * @returns {Record<string, string>} Mapa de variables leídas del archivo.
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

/** Variables cargadas desde `.env` en la raíz del proyecto. */
const archivoEnv = leerEnv(path.join(RAIZ, '.env'));
/** Obtiene una variable de entorno dando prioridad a `process.env` sobre `.env`. @param {string} nombre @returns {string} */
const envValor = nombre => (process.env[nombre] ?? archivoEnv[nombre] ?? '').trim();

/** Puertos efectivos asignados a cada uno de los 6 servicios. */
const puertoCarga = Number(envValor('PORT') || 3000);
const puertoBusqueda = Number(envValor('API_BUSQUEDA_PORT') || envValor('BUSQUEDA_PORT') || 3001);
const puertoCan = Number(envValor('WRAPPER_CAN_PORT') || 3002);
const puertoCat = Number(envValor('WRAPPER_CAT_PORT') || 3003);
const puertoCv = Number(envValor('WRAPPER_CV_PORT') || 3004);
const puertoFrontend = Number(envValor('FRONTEND_PORT') || envValor('WEB_PORT') || 8080);

/** Indica si está configurada la conexión a Supabase; en caso contrario se usa un archivo JSON compartido. */
const usaSupabase = Boolean(envValor('SUPABASE_URL') && envValor('SUPABASE_SERVICE_ROLE_KEY'));
/** Ruta al archivo JSON compartido cuando se ejecuta sin Supabase. */
const localDbFile = usaSupabase
  ? ''
  : path.resolve(RAIZ, envValor('LOCAL_DB_FILE') || 'data/output/almacen-local.json');

/** Variables de entorno comunes inyectadas a todos los subprocesos hijos. */
const envComun = {
  ...process.env,
  ...(localDbFile ? { LOCAL_DB_FILE: localDbFile } : {}),
  WRAPPER_CAN_URL: envValor('WRAPPER_CAN_URL') || `http://127.0.0.1:${puertoCan}/api/wrapper/can`,
  WRAPPER_CAT_URL: envValor('WRAPPER_CAT_URL') || `http://127.0.0.1:${puertoCat}/api/wrapper/cat`,
  WRAPPER_CV_URL: envValor('WRAPPER_CV_URL') || `http://127.0.0.1:${puertoCv}/api/wrapper/cv`,
};

/** Definición de los 6 servicios a lanzar (nombre, script de entrada, puerto y env específico). */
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

/** Lista de procesos hijos activos y bandera para evitar cierres duplicados. */
const hijos = [];
let cerrando = false;

/**
 * Envía `SIGTERM` a todos los procesos hijos lanzados y finaliza el orquestador.
 *
 * @param {number} [codigo=0] - Código de salida del proceso principal.
 * @returns {void}
 */
function cerrarTodo(codigo = 0) {
  if (cerrando) return;
  cerrando = true;
  for (const hijo of hijos) {
    if (!hijo.killed) hijo.kill('SIGTERM');
  }
  setTimeout(() => process.exit(codigo), 150);
}

// Captura de señales de interrupción/terminación para limpiar todos los subprocesos.
process.on('SIGINT', () => cerrarTodo(0));
process.on('SIGTERM', () => cerrarTodo(0));

// Lanza cada servicio como subproceso Node.js prefijando sus logs con el nombre del servicio.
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

/**
 * Sondea periódicamente el endpoint `/health` de un servicio hasta que responda HTTP 2xx
 * o se agoten los intentos configurados.
 *
 * @param {{ nombre: string, puerto: number }} servicio - Descriptor del servicio.
 * @param {number} [intentos=40] - Número máximo de intentos (cada 150 ms).
 * @returns {Promise<boolean>} `true` si el servicio está saludable.
 * @throws {Error} Si el servicio no responde dentro del tiempo máximo.
 */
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

// Espera a que todos los servicios estén listos y muestra los enlaces de acceso y documentación.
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
