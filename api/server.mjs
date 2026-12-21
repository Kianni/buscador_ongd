/**
 * Servidor HTTP independiente de la API de Carga.
 *
 * Expone los endpoints REST para consultar fuentes (`/api/fuentes`), inspeccionar el estado
 * del almacén (`/api/almacen/estado`), cargar nuevas fuentes (`/api/carga`), vaciar el almacén
 * (`DELETE /api/almacen`) y consultar la especificación OpenAPI (`/openapi.json`, `/docs`).
 * No requiere frameworks externos: usa únicamente `node:http`.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarConfig } from './config.mjs';
import { AlmacenMemoria, ErrorAlmacen } from './almacen-memoria.mjs';
import { AlmacenSupabase } from './almacen-supabase.mjs';
import { AlmacenArchivo } from '../lib/almacen-archivo.mjs';
import { cargarFuentes, ErrorPeticion } from './carga.mjs';
import { describirFuentes } from './fuentes.mjs';

const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');

/** Cabeceras CORS permisivas para que el frontend local pueda consumir la API. */
const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Confirmar',
};

/** Cabeceras comunes de seguridad y caché incluidas en todas las respuestas. */
const CABECERAS_BASE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...CABECERAS_CORS,
};

/** Página HTML embebida de Swagger UI que carga `/openapi.json`. */
const HTML_DOCS = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API de Carga de ONGD — OpenAPI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <style>body { margin: 0; background: #fafafa; }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      window.SwaggerUIBundle({
        url: '/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
      });
    };
  </script>
</body>
</html>
`;

/**
 * Selecciona la implementación de almacén según la configuración disponible:
 * Supabase si hay credenciales, archivo JSON compartido si `localDbFile` está definido,
 * o memoria RAM como respaldo.
 *
 * @param {object} config Configuración cargada por `cargarConfig`.
 * @returns {AlmacenSupabase|AlmacenArchivo|AlmacenMemoria} Instancia del almacén.
 */
export function crearAlmacen(config) {
  if (config.supabaseUrl && config.supabaseClave) {
    return new AlmacenSupabase({ url: config.supabaseUrl, clave: config.supabaseClave });
  }
  if (config.localDbFile) {
    return new AlmacenArchivo(config.localDbFile);
  }
  return new AlmacenMemoria();
}

/**
 * Lee y parsea el cuerpo JSON de una petición HTTP respetando un límite máximo de bytes.
 *
 * @param {http.IncomingMessage} req Petición entrante.
 * @param {number} maxBytes Límite máximo permitido en bytes.
 * @returns {Promise<any>} Objeto JSON deserializado.
 * @throws {ErrorPeticion} Si el cuerpo supera `maxBytes` o no es JSON válido.
 */
async function leerJson(req, maxBytes) {
  const trozos = [];
  let total = 0;
  for await (const t of req) {
    total += t.length;
    if (total > maxBytes) throw new ErrorPeticion(`La petición supera el máximo de ${Math.round(maxBytes / 1048576)} MB.`);
    trozos.push(t);
  }
  try { return JSON.parse(Buffer.concat(trozos).toString('utf8')); }
  catch { throw new ErrorPeticion('El cuerpo de la petición no es JSON válido.'); }
}

/** Mapeo entre códigos de error de almacén y códigos de estado HTTP. */
const ESTADO_HTTP = { FUENTE_YA_CARGADA: 409, SIN_CONEXION: 502, ESQUEMA_NO_INSTALADO: 500, CLAVE_NO_VALIDA: 500, ERROR_ALMACEN: 502 };

/**
 * Construye el servidor HTTP de la API de Carga sin abrir el puerto todavía.
 *
 * @param {object} config Configuración de la API.
 * @param {object} [almacen=crearAlmacen(config)] Almacén inyectable (útil para tests).
 * @returns {http.Server} Instancia del servidor HTTP lista para `.listen()`.
 */
export function crearServidor(config, almacen = crearAlmacen(config)) {
  const enviar = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', ...CABECERAS_BASE, ...cabecerasExtra });
    res.end(JSON.stringify(cuerpo));
  };

  const metodoNoPermitido = (res, metodo, ruta, permitidos) =>
    enviar(
      res,
      405,
      { error: 'METODO_NO_PERMITIDO', mensaje: `El método ${metodo} no está permitido en ${ruta}.` },
      { Allow: permitidos },
    );

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      // Respuesta preflight CORS.
      if (metodo === 'OPTIONS') {
        res.writeHead(204, CABECERAS_BASE);
        return res.end();
      }

      if (ruta === '/health') {
        if (metodo !== 'GET') return metodoNoPermitido(res, metodo, ruta, 'GET, OPTIONS');
        return enviar(res, 200, { estado: 'ok', servicio: 'api-carga', almacen: almacen.tipo });
      }

      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') return metodoNoPermitido(res, metodo, ruta, 'GET, OPTIONS');
        const especificacion = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...CABECERAS_BASE });
        return res.end(especificacion);
      }

      if (ruta === '/docs') {
        if (metodo !== 'GET') return metodoNoPermitido(res, metodo, ruta, 'GET, OPTIONS');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...CABECERAS_BASE });
        return res.end(HTML_DOCS);
      }

      if (ruta === '/api/fuentes') {
        if (metodo !== 'GET') return metodoNoPermitido(res, metodo, ruta, 'GET, OPTIONS');
        return enviar(res, 200, describirFuentes(config.dirDatos));
      }

      if (ruta === '/api/almacen/estado') {
        if (metodo !== 'GET') return metodoNoPermitido(res, metodo, ruta, 'GET, OPTIONS');
        return enviar(res, 200, await almacen.estado());
      }

      if (ruta === '/api/carga') {
        if (metodo !== 'POST') return metodoNoPermitido(res, metodo, ruta, 'POST, OPTIONS');
        if (!/^application\/json/i.test(req.headers['content-type'] ?? '')) throw new ErrorPeticion('Content-Type debe ser application/json.');
        return enviar(res, 200, await cargarFuentes(almacen, await leerJson(req, config.maxBytes), config.dirDatos, config));
      }

      if (ruta === '/api/almacen') {
        if (metodo !== 'DELETE') return metodoNoPermitido(res, metodo, ruta, 'DELETE, OPTIONS');
        // Cabecera obligatoria: evita borrados accidentales o lanzados desde otra página.
        if (req.headers['x-confirmar'] !== 'borrar') return enviar(res, 400, { error: 'CONFIRMACION_REQUERIDA', mensaje: 'Falta la cabecera X-Confirmar: borrar.' });
        return enviar(res, 200, { borrado: await almacen.borrar(), estado: await almacen.estado() });
      }

      return enviar(res, 404, { error: 'NO_ENCONTRADO', mensaje: 'Endpoint desconocido.' });
    } catch (e) {
      if (e instanceof ErrorPeticion) return enviar(res, 400, { error: 'PETICION_NO_VALIDA', mensaje: e.message });
      if (e instanceof ErrorAlmacen) return enviar(res, ESTADO_HTTP[e.codigo] ?? 500, { error: e.codigo, mensaje: e.message });
      console.error(e);
      enviar(res, 500, { error: 'ERROR_INTERNO', mensaje: 'Error interno del servidor.' });
    }
  });
}

// Arranque directo cuando se ejecuta `node api/server.mjs` como proceso principal.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = cargarConfig();
  const almacen = crearAlmacen(config);
  const servidor = crearServidor(config, almacen);
  servidor.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `El puerto ${config.puerto} está ocupado. Use otro: PORT=3001 npm run api` : e.message); process.exitCode = 1; });
  servidor.listen(config.puerto, '127.0.0.1', () => {
    console.log(`API de Carga de ONGD: http://127.0.0.1:${config.puerto}`);
    console.log(`Documentación OpenAPI: http://127.0.0.1:${config.puerto}/docs`);
    console.log(`Wrappers HTTP: ${config.usarWrappers ? `activos (CAN=${config.wrapperUrls.CAN}, CAT=${config.wrapperUrls.CAT}, CV=${config.wrapperUrls.CV})` : 'desactivados (extracción directa)'}`);
    console.log(
      almacen.tipo === 'supabase'
        ? `Almacén: Supabase (${config.supabaseUrl})`
        : almacen.tipo === 'archivo'
          ? `Almacén: ARCHIVO LOCAL COMPARTIDO (${config.localDbFile})`
          : 'Almacén: EN MEMORIA (sin SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY en .env). Los datos se pierden al parar el servidor.',
    );
  });
}
