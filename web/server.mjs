// Servidor HTTP independiente del Frontend (Carga y Búsqueda). Sin dependencias externas: node web/server.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR_WEB = path.dirname(fileURLToPath(import.meta.url));

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const CABECERAS_BASE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function cargarConfigFrontend(env = process.env) {
  return {
    puerto: Number(env.FRONTEND_PORT || env.WEB_PORT || 8080),
    host: env.FRONTEND_HOST || '127.0.0.1',
    apiCargaUrl: (env.API_CARGA_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/+$/, ''),
    apiBusquedaUrl: (env.API_BUSQUEDA_URL || `http://127.0.0.1:${env.API_BUSQUEDA_PORT || env.BUSQUEDA_PORT || 3001}`).replace(/\/+$/, ''),
  };
}

export function crearServidorFrontend(config = cargarConfigFrontend()) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      if (ruta === '/health') {
        if (metodo !== 'GET') {
          res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET', ...CABECERAS_BASE });
          return res.end(JSON.stringify({ error: 'METODO_NO_PERMITIDO' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...CABECERAS_BASE });
        return res.end(JSON.stringify({ estado: 'ok', servicio: 'frontend' }));
      }

      if (metodo !== 'GET' && metodo !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', ...CABECERAS_BASE });
        return res.end();
      }

      if (ruta === '/config.js') {
        const js = `window.__ONGD_CONFIG__ = ${JSON.stringify({
          apiCargaUrl: config.apiCargaUrl,
          apiBusquedaUrl: config.apiBusquedaUrl,
        })};\n`;
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', ...CABECERAS_BASE });
        return res.end(metodo === 'HEAD' ? undefined : js);
      }

      if (ruta === '/') {
        res.writeHead(302, { Location: '/carga', ...CABECERAS_BASE });
        return res.end();
      }

      const archivo = ruta === '/carga'
        ? 'carga.html'
        : ruta === '/busqueda'
          ? 'busqueda.html'
          : ruta.startsWith('/web/')
            ? decodeURIComponent(ruta.slice(5))
            : null;

      const destino = archivo && path.resolve(DIR_WEB, archivo);
      if (!destino || path.relative(DIR_WEB, destino).startsWith('..') || archivo.includes('\0') || archivo === 'server.mjs') {
        res.writeHead(404, CABECERAS_BASE);
        return res.end('No encontrado');
      }

      const cuerpo = await fs.readFile(destino);
      res.writeHead(200, {
        'Content-Type': TIPOS[path.extname(destino)] ?? 'application/octet-stream',
        ...CABECERAS_BASE,
      });
      res.end(metodo === 'HEAD' ? undefined : cuerpo);
    } catch (e) {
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = cargarConfigFrontend();
  const servidor = crearServidorFrontend(config);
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
