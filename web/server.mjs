/**
 * @fileoverview Servidor HTTP independiente para servir las interfaces web del Frontend
 * (Carga de datos y Búsqueda/Mapa) sin dependencias externas de Node.js.
 *
 * Se encarga de exponer las vistas HTML, sus recursos estáticos bajo `/web/`,
 * la configuración dinámica en `/config.js` y el endpoint de salud `/health`.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Directorio absoluto donde residen los archivos estáticos del frontend (`web/`).
 * @type {string}
 */
const DIR_WEB = path.dirname(fileURLToPath(import.meta.url));

/**
 * Mapa de extensiones de archivo a sus correspondientes tipos MIME con codificación UTF-8 cuando aplica.
 * @type {Record<string, string>}
 */
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/**
 * Cabeceras HTTP comunes aplicadas a todas las respuestas para evitar caché y MIME-sniffing.
 * @type {Record<string, string>}
 */
const CABECERAS_BASE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Carga la configuración del servidor frontend a partir de variables de entorno.
 * Normaliza las URLs de las APIs eliminando barras diagonales finales.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env] - Objeto de variables de entorno a consultar.
 * @returns {{ puerto: number, host: string, apiCargaUrl: string, apiBusquedaUrl: string }} Configuración resuelta del servidor.
 */
export function cargarConfigFrontend(env = process.env) {
  return {
    puerto: Number(env.FRONTEND_PORT || env.WEB_PORT || 8080),
    host: env.FRONTEND_HOST || '127.0.0.1',
    apiCargaUrl: (env.API_CARGA_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/+$/, ''),
    apiBusquedaUrl: (env.API_BUSQUEDA_URL || `http://127.0.0.1:${env.API_BUSQUEDA_PORT || env.BUSQUEDA_PORT || 3001}`).replace(/\/+$/, ''),
  };
}

/**
 * Crea e inicializa la instancia del servidor HTTP del frontend.
 *
 * Rutas soportadas:
 * - `GET /health`: comprobación de estado del servicio.
 * - `GET|HEAD /config.js`: inyecta en `window.__ONGD_CONFIG__` las URLs de las APIs backend.
 * - `GET|HEAD /`: redirige (302) a `/carga`.
 * - `GET|HEAD /carga` y `/busqueda`: sirven `carga.html` y `busqueda.html`.
 * - `GET|HEAD /web/*`: sirven recursos estáticos validando que no haya path traversal ni acceso a `server.mjs`.
 *
 * @param {{ puerto: number, host: string, apiCargaUrl: string, apiBusquedaUrl: string }} [config=cargarConfigFrontend()] - Configuración del servidor y URLs de las APIs.
 * @returns {http.Server} Instancia del servidor HTTP lista para escuchar peticiones.
 */
export function crearServidorFrontend(config = cargarConfigFrontend()) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      // Endpoint de comprobación de salud: solo admite peticiones GET.
      if (ruta === '/health') {
        if (metodo !== 'GET') {
          res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET', ...CABECERAS_BASE });
          return res.end(JSON.stringify({ error: 'METODO_NO_PERMITIDO' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...CABECERAS_BASE });
        return res.end(JSON.stringify({ estado: 'ok', servicio: 'frontend' }));
      }

      // El resto de rutas son de solo lectura (GET y HEAD).
      if (metodo !== 'GET' && metodo !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', ...CABECERAS_BASE });
        return res.end();
      }

      // Script dinámico de configuración consumido por carga.html y busqueda.html.
      if (ruta === '/config.js') {
        const js = `window.__ONGD_CONFIG__ = ${JSON.stringify({
          apiCargaUrl: config.apiCargaUrl,
          apiBusquedaUrl: config.apiBusquedaUrl,
        })};\n`;
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', ...CABECERAS_BASE });
        return res.end(metodo === 'HEAD' ? undefined : js);
      }

      // Redirección de la raíz hacia la vista principal de carga.
      if (ruta === '/') {
        res.writeHead(302, { Location: '/carga', ...CABECERAS_BASE });
        return res.end();
      }

      // Resolución de la ruta solicitada a un nombre de archivo relativo dentro de DIR_WEB.
      const archivo = ruta === '/carga'
        ? 'carga.html'
        : ruta === '/busqueda'
          ? 'busqueda.html'
          : ruta.startsWith('/web/')
            ? decodeURIComponent(ruta.slice(5))
            : null;

      // Validación de seguridad: impide path traversal fuera de DIR_WEB, bytes nulos y exposición del propio server.mjs.
      const destino = archivo && path.resolve(DIR_WEB, archivo);
      if (!destino || path.relative(DIR_WEB, destino).startsWith('..') || archivo.includes('\0') || archivo === 'server.mjs') {
        res.writeHead(404, CABECERAS_BASE);
        return res.end('No encontrado');
      }

      // Lectura y envío del archivo estático; en peticiones HEAD solo se envían las cabeceras.
      const cuerpo = await fs.readFile(destino);
      res.writeHead(200, {
        'Content-Type': TIPOS[path.extname(destino)] ?? 'application/octet-stream',
        ...CABECERAS_BASE,
      });
      res.end(metodo === 'HEAD' ? undefined : cuerpo);
    } catch (e) {
      // Archivo inexistente o directorio solicitado directamente -> 404; cualquier otro fallo -> 500.
      if (e.code === 'ENOENT' || e.code === 'EISDIR') {
        res.writeHead(404, CABECERAS_BASE);
        return res.end('No encontrado');
      }
      console.error(e);
      res.writeHead(500, CABECERAS_BASE);
      res.end('Error interno del servidor.');
    }
  });
}

// Arranque directo del servidor cuando el módulo se ejecuta como punto de entrada principal.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = cargarConfigFrontend();
  const servidor = crearServidorFrontend(config);
  // Manejo de errores de arranque (por ejemplo, puerto ya ocupado).
  servidor.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `El puerto ${config.puerto} está ocupado. Use otro: FRONTEND_PORT=8081 node web/server.mjs` : e.message);
    process.exitCode = 1;
  });
  servidor.listen(config.puerto, config.host, () => {
    console.log(`Frontend Carga:    http://${config.host}:${config.puerto}/carga`);
    console.log(`Frontend Búsqueda: http://${config.host}:${config.puerto}/busqueda`);
    console.log(`API Carga:         ${config.apiCargaUrl}`);
    console.log(`API Búsqueda:      ${config.apiBusquedaUrl}`);
  });
}
