// Servidor HTTP independiente del Wrapper de Catalunya (CAT). Sin dependencias externas: node wrappers/catalunya/server.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCAT, ErrorFormato } from './wrapper.mjs';

const MAX_BYTES_DEFECTO = 10 * 1024 * 1024;
const RUTA_OPENAPI = new URL('./openapi.json', import.meta.url);
const TIPOS_PERMITIDOS = new Set(['application/xml', 'text/xml', 'text/plain']);

const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const CABECERAS_BASE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...CABECERAS_CORS,
};

const HTML_DOCS = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Wrapper Catalunya (CAT) — OpenAPI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: '/openapi.json',
      dom_id: '#swagger-ui',
      presets: [SwaggerUIBundle.presets.apis],
      layout: 'BaseLayout'
    });
  </script>
</body>
</html>
`;

class ErrorPayloadGrande extends Error {
  constructor(maxBytes) {
    super(`El cuerpo de la petición supera el máximo permitido de ${maxBytes} bytes.`);
    this.name = 'ErrorPayloadGrande';
  }
}

function extraerTipoContenido(valor) {
  if (typeof valor !== 'string') return '';
  return valor.split(';')[0].trim().toLowerCase();
}

async function leerCuerpo(req, maxBytes) {
  const longitudDeclarada = Number(req.headers['content-length']);
  if (Number.isFinite(longitudDeclarada) && longitudDeclarada > maxBytes) {
    req.resume();
    throw new ErrorPayloadGrande(maxBytes);
  }

  const trozos = [];
  let total = 0;
  for await (const trozo of req) {
    total += trozo.length;
    if (total > maxBytes) {
      req.resume();
      throw new ErrorPayloadGrande(maxBytes);
    }
    trozos.push(trozo);
  }
  return Buffer.concat(trozos);
}

export function crearServidor(opciones = {}) {
  const maxBytes = opciones.maxBytes ?? MAX_BYTES_DEFECTO;

  const enviarJson = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, {
      'Content-Type': 'application/json; charset=utf-8',
      ...CABECERAS_BASE,
      ...cabecerasExtra,
    });
    res.end(JSON.stringify(cuerpo));
  };

  const enviarMetodoNoPermitido = (res, permitidos) =>
    enviarJson(
      res,
      405,
      { error: 'METODO_NO_PERMITIDO', mensaje: `Método no permitido. Use: ${permitidos.join(', ')}.` },
      { Allow: permitidos.join(', ') }
    );

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      if (metodo === 'OPTIONS') {
        res.writeHead(204, { ...CABECERAS_BASE });
        return res.end();
      }

      if (ruta === '/health') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'wrapper-catalunya',
          fuente: 'CAT',
          formato_entrada: 'XML',
        });
      }

      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        const contenido = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          ...CABECERAS_BASE,
        });
        return res.end(contenido);
      }

      if (ruta === '/docs') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          ...CABECERAS_BASE,
        });
        return res.end(HTML_DOCS);
      }

      if (ruta === '/api/wrapper/cat') {
        if (metodo !== 'POST') return enviarMetodoNoPermitido(res, ['POST', 'OPTIONS']);
        const tipo = extraerTipoContenido(req.headers['content-type']);
        if (!TIPOS_PERMITIDOS.has(tipo)) {
          return enviarJson(res, 415, {
            error: 'CONTENT_TYPE_NO_VALIDO',
            mensaje: 'Content-Type debe ser application/xml, text/xml o text/plain.',
          });
        }
        const cuerpo = await leerCuerpo(req, maxBytes);
        const resultado = convertirCAT(cuerpo);
        return enviarJson(res, 200, resultado);
      }

      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: 'Ruta no encontrada.',
      });
    } catch (e) {
      if (e instanceof ErrorFormato) {
        return enviarJson(res, 400, {
          error: e.codigo,
          mensaje: e.message,
          ...(e.detalles !== undefined ? { detalles: e.detalles } : {}),
        });
      }
      if (e instanceof ErrorPayloadGrande) {
        return enviarJson(res, 413, {
          error: 'PAYLOAD_DEMASIADO_GRANDE',
          mensaje: e.message,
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
  const puerto = Number(process.env.WRAPPER_CAT_PORT || process.env.PORT || 3003);
  const servidor = crearServidor();
  servidor.on('error', e => {
    console.error(
      e.code === 'EADDRINUSE'
        ? `El puerto ${puerto} está ocupado. Use otro: WRAPPER_CAT_PORT=3013 node wrappers/catalunya/server.mjs`
        : e.message
    );
    process.exitCode = 1;
  });
  servidor.listen(puerto, '127.0.0.1', () => {
    console.log(`Wrapper Catalunya (CAT): http://127.0.0.1:${puerto}`);
    console.log(`Documentación OpenAPI:   http://127.0.0.1:${puerto}/docs`);
  });
}
