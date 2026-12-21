/**
 * @fileoverview Servidor HTTP independiente del Wrapper de Comunitat Valenciana (CV).
 * Expone endpoints para salud, especificación OpenAPI, Swagger UI y conversión
 * de archivos CSV de Comunitat Valenciana a JSON estructurado.
 * Sin dependencias externas: ejecutar con `node wrappers/valenciana/server.mjs`.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCV, ErrorFormato } from './wrapper.mjs';

/** Directorio absoluto donde reside este módulo. @type {string} */
const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
/** Ruta al archivo de especificación OpenAPI del wrapper de Comunitat Valenciana. @type {string} */
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');
/** Límite máximo por defecto del cuerpo de la petición HTTP (10 MiB). @type {number} */
const MAX_BYTES_DEFECTO = 10 * 1024 * 1024; // 10 MB

/** Cabeceras CORS para habilitar peticiones desde navegadores y Swagger UI. @type {Record<string, string>} */
const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

/** Cabeceras estándar para respuestas JSON sin caché y con protección MIME. @type {Record<string, string>} */
const CABECERAS_JSON = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...CABECERAS_CORS,
};

/** Documento HTML estático con Swagger UI apuntando a `/openapi.json`. @type {string} */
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

/**
 * Error lanzado cuando el cuerpo de la petición supera el máximo de bytes permitido.
 */
class ErrorPayloadDemasiadoGrande extends Error {
  /**
   * @param {number} maxBytes - Límite máximo configurado en bytes.
   */
  constructor(maxBytes) {
    super(`El cuerpo de la petición supera el límite máximo permitido de ${maxBytes} bytes.`);
    this.name = 'ErrorPayloadDemasiadoGrande';
  }
}

/**
 * Lee el flujo del cuerpo de la petición HTTP verificando que no supere `maxBytes`.
 *
 * @param {import('node:http').IncomingMessage} req - Petición HTTP entrante.
 * @param {number} maxBytes - Límite máximo permitido en bytes.
 * @returns {Promise<Buffer>} Cuerpo completo de la petición como Buffer.
 * @throws {ErrorPayloadDemasiadoGrande} Si el tamaño acumulado excede `maxBytes`.
 */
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

/**
 * Comprueba si la cabecera `Content-Type` corresponde a `text/csv` o `text/plain`
 * (admitiendo parámetros opcionales como `; charset=utf-8`).
 *
 * @param {string|undefined} cabecera - Valor de la cabecera `Content-Type`.
 * @returns {boolean} `true` si el tipo de contenido es aceptado.
 */
function esContentTypeCsvOTexto(cabecera) {
  return /^text\/(?:csv|plain)(?:\s*;|$)/i.test(String(cabecera ?? '').trim());
}

/**
 * Crea e inicializa el servidor HTTP del wrapper de Comunitat Valenciana.
 *
 * @param {object} [opciones={}] - Opciones de configuración del servidor.
 * @param {number} [opciones.maxBytes=MAX_BYTES_DEFECTO] - Límite máximo del payload en bytes.
 * @returns {import('node:http').Server} Instancia del servidor HTTP lista para escuchar peticiones.
 */
export function crearServidor({ maxBytes = MAX_BYTES_DEFECTO } = {}) {
  /**
   * Envía una respuesta HTTP con cuerpo JSON serializado y cabeceras estándar.
   * @param {import('node:http').ServerResponse} res - Respuesta HTTP.
   * @param {number} estado - Código de estado HTTP.
   * @param {unknown} cuerpo - Objeto serializable a JSON.
   * @param {Record<string, string>} [cabecerasExtra={}] - Cabeceras adicionales opcionales.
   */
  const enviarJson = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, { ...CABECERAS_JSON, ...cabecerasExtra });
    res.end(JSON.stringify(cuerpo));
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      // Gestión de peticiones preflight CORS.
      if (metodo === 'OPTIONS') {
        res.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...CABECERAS_CORS,
        });
        return res.end();
      }

      // Endpoint de comprobación de salud del servicio.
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

      // Entrega de la especificación OpenAPI en formato JSON.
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

      // Entrega de la interfaz interactiva Swagger UI.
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

      // Endpoint principal: valida Content-Type, lee el CSV y lo convierte a JSON.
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

      // Ruta desconocida -> HTTP 404.
      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: `Ruta desconocida: ${ruta}.`,
      });
    } catch (e) {
      // Cuerpo superior al máximo permitido -> HTTP 413.
      if (e instanceof ErrorPayloadDemasiadoGrande) {
        return enviarJson(res, 413, {
          error: 'PAYLOAD_DEMASIADO_GRANDE',
          mensaje: e.message,
        });
      }
      // Errores de formato o estructura CSV -> HTTP 400.
      if (e instanceof ErrorFormato) {
        return enviarJson(res, 400, {
          error: e.codigo,
          mensaje: e.message,
          ...(e.detalles !== undefined ? { detalles: e.detalles } : {}),
        });
      }
      // Cualquier otro error inesperado -> HTTP 500.
      console.error(e);
      return enviarJson(res, 500, {
        error: 'ERROR_INTERNO',
        mensaje: 'Error interno del servidor.',
      });
    }
  });
}

// Arranque autónomo cuando el archivo se ejecuta directamente con Node.js.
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
