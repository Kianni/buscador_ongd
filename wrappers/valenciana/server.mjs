// Servidor HTTP independiente del Wrapper de Comunitat Valenciana (CV).
// Sin dependencias externas: node wrappers/valenciana/server.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCV, ErrorFormato } from './wrapper.mjs';

const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');
const MAX_BYTES_DEFECTO = 10 * 1024 * 1024; // 10 MB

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
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Wrapper Comunitat Valenciana (CV) - Swagger UI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: '/openapi.json',
      dom_id: '#swagger-ui'
    });
  </script>
</body>
</html>
`;

class ErrorPayloadDemasiadoGrande extends Error {
  constructor(maxBytes) {
    super(`El cuerpo de la petición supera el límite máximo permitido de ${maxBytes} bytes.`);
    this.name = 'ErrorPayloadDemasiadoGrande';
  }
}

async function leerCuerpo(req, maxBytes) {
  const trozos = [];
  let total = 0;
  for await (const trozo of req) {
    total += trozo.length;
    if (total > maxBytes) {
      throw new ErrorPayloadDemasiadoGrande(maxBytes);
    }
    trozos.push(trozo);
  }
  return Buffer.concat(trozos);
}

function esContentTypeCsvOTexto(cabecera) {
  return /^text\/(?:csv|plain)(?:\s*;|$)/i.test(String(cabecera ?? '').trim());
}

export function crearServidor({ maxBytes = MAX_BYTES_DEFECTO } = {}) {
  const enviarJson = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, { ...CABECERAS_JSON, ...cabecerasExtra });
    res.end(JSON.stringify(cuerpo));
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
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
          return enviarJson(
            res,
            405,
            { error: 'METODO_NO_PERMITIDO', mensaje: `El método ${metodo} no está permitido en /health.` },
            { Allow: 'GET, OPTIONS' }
          );
        }
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'wrapper-valenciana',
          fuente: 'CV',
          formato_entrada: 'CSV',
        });
      }

      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') {
          return enviarJson(
            res,
            405,
            { error: 'METODO_NO_PERMITIDO', mensaje: `El método ${metodo} no está permitido en /openapi.json.` },
            { Allow: 'GET, OPTIONS' }
          );
        }
        const especificacion = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, CABECERAS_JSON);
        return res.end(especificacion);
      }

      if (ruta === '/docs') {
        if (metodo !== 'GET') {
          return enviarJson(
            res,
            405,
            { error: 'METODO_NO_PERMITIDO', mensaje: `El método ${metodo} no está permitido en /docs.` },
            { Allow: 'GET, OPTIONS' }
          );
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...CABECERAS_CORS,
        });
        return res.end(HTML_DOCS);
      }

      if (ruta === '/api/wrapper/cv') {
        if (metodo !== 'POST') {
          return enviarJson(
            res,
            405,
            { error: 'METODO_NO_PERMITIDO', mensaje: `El método ${metodo} no está permitido en /api/wrapper/cv.` },
            { Allow: 'POST, OPTIONS' }
          );
        }

        if (!esContentTypeCsvOTexto(req.headers['content-type'])) {
          return enviarJson(res, 415, {
            error: 'CONTENT_TYPE_NO_VALIDO',
            mensaje: 'Content-Type debe ser text/csv o text/plain.',
          });
        }

        const cuerpo = await leerCuerpo(req, maxBytes);
        const resultado = convertirCV(cuerpo);
        return enviarJson(res, 200, resultado);
      }

      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: `Ruta desconocida: ${ruta}.`,
      });
    } catch (e) {
      if (e instanceof ErrorPayloadDemasiadoGrande) {
        return enviarJson(res, 413, {
          error: 'PAYLOAD_DEMASIADO_GRANDE',
          mensaje: e.message,
        });
      }
      if (e instanceof ErrorFormato) {
        return enviarJson(res, 400, {
          error: e.codigo,
          mensaje: e.message,
          ...(e.detalles !== undefined ? { detalles: e.detalles } : {}),
        });
      }
      console.error(e);
      return enviarJson(res, 500, {
        error: 'ERROR_INTERNO',
        mensaje: 'Error interno del servidor.',
      });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const puerto = Number(process.env.WRAPPER_CV_PORT || process.env.PORT || 3004);
  const servidor = crearServidor();
  servidor.on('error', e => {
    console.error(
      e.code === 'EADDRINUSE'
        ? `El puerto ${puerto} está ocupado. Use otro: WRAPPER_CV_PORT=3014 node wrappers/valenciana/server.mjs`
        : e.message
    );
    process.exitCode = 1;
  });
  servidor.listen(puerto, '127.0.0.1', () => {
    console.log(`Wrapper Comunitat Valenciana (CV): http://127.0.0.1:${puerto}/api/wrapper/cv`);
    console.log(`Documentación Swagger UI: http://127.0.0.1:${puerto}/docs`);
  });
}
