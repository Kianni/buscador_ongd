// Servidor HTTP independiente del Wrapper de Canarias (CAN). Sin dependencias: node wrappers/canarias/server.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCAN, ErrorFormato } from './wrapper.mjs';

const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');
const MAX_BYTES_DEFECTO = 10 * 1024 * 1024;
const CONTENT_TYPES_ACEPTADOS = new Set(['application/json', 'text/plain']);

const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const CABECERAS_JSON = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...CABECERAS_CORS,
};

const HTML_DOCS = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wrapper Canarias (CAN) — OpenAPI</title>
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

class ErrorHttp extends Error {
  constructor(estado, codigo, mensaje, cabeceras = {}) {
    super(mensaje);
    this.name = 'ErrorHttp';
    this.estado = estado;
    this.codigo = codigo;
    this.cabeceras = cabeceras;
  }
}

function tipoContenidoDe(cabecera) {
  return String(cabecera ?? '').split(';')[0].trim().toLowerCase();
}

async function leerCuerpo(req, maxBytes) {
  const trozos = [];
  let total = 0;
  let excedido = false;

  for await (const trozo of req) {
    total += trozo.length;
    if (total > maxBytes) {
      excedido = true;
      trozos.length = 0;
      if (total > maxBytes + 1024 * 1024) break;
      continue;
    }
    trozos.push(trozo);
  }

  if (excedido) {
    throw new ErrorHttp(
      413,
      'PAYLOAD_DEMASIADO_GRANDE',
      `El cuerpo de la petición supera el límite máximo permitido de ${maxBytes} bytes.`,
    );
  }

  return Buffer.concat(trozos);
}

const METODOS_POR_RUTA = {
  '/health': 'GET, OPTIONS',
  '/openapi.json': 'GET, OPTIONS',
  '/docs': 'GET, OPTIONS',
  '/api/wrapper/can': 'POST, OPTIONS',
};

export function crearServidor(opciones = {}) {
  const maxBytes = opciones.maxBytes ?? MAX_BYTES_DEFECTO;

  const enviarJson = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, { ...CABECERAS_JSON, ...cabecerasExtra });
    res.end(JSON.stringify(cuerpo));
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      if (metodo === 'OPTIONS') {
        res.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...CABECERAS_CORS,
        });
        return res.end();
      }

      if (ruta === '/health') {
        if (metodo !== 'GET') {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /health.`, { Allow: METODOS_POR_RUTA['/health'] });
        }
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'wrapper-canarias',
          fuente: 'CAN',
          formato_entrada: 'JSON',
        });
      }

      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /openapi.json.`, { Allow: METODOS_POR_RUTA['/openapi.json'] });
        }
        const especificacion = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, CABECERAS_JSON);
        return res.end(especificacion);
      }

      if (ruta === '/docs') {
        if (metodo !== 'GET') {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /docs.`, { Allow: METODOS_POR_RUTA['/docs'] });
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...CABECERAS_CORS,
        });
        return res.end(HTML_DOCS);
      }

      if (ruta === '/api/wrapper/can') {
        if (metodo !== 'POST') {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /api/wrapper/can.`, { Allow: METODOS_POR_RUTA['/api/wrapper/can'] });
        }
        const tipo = tipoContenidoDe(req.headers['content-type']);
        if (!CONTENT_TYPES_ACEPTADOS.has(tipo)) {
          throw new ErrorHttp(
            415,
            'CONTENT_TYPE_NO_VALIDO',
            'Content-Type no soportado. Debe ser application/json o text/plain.',
          );
        }
        const cuerpo = await leerCuerpo(req, maxBytes);
        const resultado = convertirCAN(cuerpo);
        return enviarJson(res, 200, resultado);
      }

      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: `Ruta no encontrada: ${ruta}`,
      });
    } catch (error) {
      if (error instanceof ErrorFormato) {
        const cuerpo = { error: error.codigo, mensaje: error.message };
        if (error.detalles !== undefined) cuerpo.detalles = error.detalles;
        return enviarJson(res, 400, cuerpo);
      }
      if (error instanceof ErrorHttp) {
        return enviarJson(res, error.estado, { error: error.codigo, mensaje: error.message }, error.cabeceras);
      }
      console.error(error);
      return enviarJson(res, 500, {
        error: 'ERROR_INTERNO',
        mensaje: 'Error interno del servidor.',
      });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const puerto = Number(process.env.WRAPPER_CAN_PORT || process.env.PORT || 3002);
  const servidor = crearServidor();
  servidor.on('error', error => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `El puerto ${puerto} está ocupado. Use otro: WRAPPER_CAN_PORT=3012 node wrappers/canarias/server.mjs`
        : error.message,
    );
    process.exitCode = 1;
  });
  servidor.listen(puerto, '127.0.0.1', () => {
    console.log(`Wrapper Canarias (CAN): http://127.0.0.1:${puerto}`);
    console.log(`Documentación OpenAPI: http://127.0.0.1:${puerto}/docs`);
  });
}
