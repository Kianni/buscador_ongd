/**
 * @fileoverview Servidor HTTP independiente del Wrapper de Catalunya (CAT).
 * Expone endpoints para salud, especificación OpenAPI, Swagger UI y conversión
 * de documentos XML de Catalunya a JSON estructurado.
 * Sin dependencias externas: ejecutar con `node wrappers/catalunya/server.mjs`.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCAT, ErrorFormato } from './wrapper.mjs';

/** Límite máximo por defecto del cuerpo de la petición HTTP (10 MiB). @type {number} */
const MAX_BYTES_DEFECTO = 10 * 1024 * 1024;
/** URL local del archivo de especificación OpenAPI del wrapper de Catalunya. @type {URL} */
const RUTA_OPENAPI = new URL('./openapi.json', import.meta.url);
/** Tipos MIME aceptados por el endpoint de conversión XML. @type {Set<string>} */
const TIPOS_PERMITIDOS = new Set(['application/xml', 'text/xml', 'text/plain']);

/** Cabeceras CORS para habilitar llamadas desde navegadores y Swagger UI. @type {Record<string, string>} */
const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

/** Cabeceras base de seguridad, control de caché y CORS. @type {Record<string, string>} */
const CABECERAS_BASE = {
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

/**
 * Error lanzado cuando el cuerpo de una petición HTTP excede el límite de bytes permitido.
 */
class ErrorPayloadGrande extends Error {
  /**
   * @param {number} maxBytes - Límite máximo configurado en bytes.
   */
  constructor(maxBytes) {
    super(`El cuerpo de la petición supera el máximo permitido de ${maxBytes} bytes.`);
    this.name = 'ErrorPayloadGrande';
  }
}

/**
 * Obtiene el tipo MIME limpio (sin parámetros como `; charset=utf-8`) a partir
 * de la cabecera `Content-Type`.
 *
 * @param {string|undefined} valor - Valor de la cabecera `Content-Type`.
 * @returns {string} Tipo MIME en minúsculas o cadena vacía si no es string.
 */
function extraerTipoContenido(valor) {
  if (typeof valor !== 'string') return '';
  return valor.split(';')[0].trim().toLowerCase();
}

/**
 * Lee el cuerpo completo de la petición HTTP verificando el límite máximo de bytes
 * tanto por la cabecera `Content-Length` como durante la lectura del stream.
 *
 * @param {import('node:http').IncomingMessage} req - Petición HTTP entrante.
 * @param {number} maxBytes - Límite máximo permitido en bytes.
 * @returns {Promise<Buffer>} Contenido completo del cuerpo como Buffer.
 * @throws {ErrorPayloadGrande} Si el tamaño declarado o leído supera `maxBytes`.
 */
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

/**
 * Crea e inicializa el servidor HTTP del wrapper de Catalunya.
 *
 * @param {object} [opciones={}] - Opciones de configuración.
 * @param {number} [opciones.maxBytes=MAX_BYTES_DEFECTO] - Tamaño máximo de payload en bytes.
 * @returns {import('node:http').Server} Servidor HTTP listo para aceptar conexiones.
 */
export function crearServidor(opciones = {}) {
  const maxBytes = opciones.maxBytes ?? MAX_BYTES_DEFECTO;

  /**
   * Envía una respuesta JSON con cabeceras base y estado HTTP indicado.
   * @param {import('node:http').ServerResponse} res - Respuesta HTTP.
   * @param {number} estado - Código de estado HTTP.
   * @param {unknown} cuerpo - Carga útil serializable a JSON.
   * @param {Record<string, string>} [cabecerasExtra={}] - Cabeceras adicionales.
   */
  const enviarJson = (res, estado, cuerpo, cabecerasExtra = {}) => {
    res.writeHead(estado, {
      'Content-Type': 'application/json; charset=utf-8',
      ...CABECERAS_BASE,
      ...cabecerasExtra,
    });
    res.end(JSON.stringify(cuerpo));
  };

  /**
   * Responde con HTTP 405 Method Not Allowed e incluye la cabecera `Allow`.
   * @param {import('node:http').ServerResponse} res - Respuesta HTTP.
   * @param {string[]} permitidos - Lista de métodos HTTP permitidos para la ruta.
   */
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

      // Gestión de peticiones preflight CORS.
      if (metodo === 'OPTIONS') {
        res.writeHead(204, { ...CABECERAS_BASE });
        return res.end();
      }

      // Comprobación de estado del servicio.
      if (ruta === '/health') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'wrapper-catalunya',
          fuente: 'CAT',
          formato_entrada: 'XML',
        });
      }

      // Entrega de la especificación OpenAPI en formato JSON.
      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        const contenido = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          ...CABECERAS_BASE,
        });
        return res.end(contenido);
      }

      // Entrega de la página Swagger UI.
      if (ruta === '/docs') {
        if (metodo !== 'GET') return enviarMetodoNoPermitido(res, ['GET', 'OPTIONS']);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          ...CABECERAS_BASE,
        });
        return res.end(HTML_DOCS);
      }

      // Endpoint principal: valida Content-Type, lee el XML y lo transforma a JSON.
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

      // Ruta desconocida -> HTTP 404.
      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: 'Ruta no encontrada.',
      });
    } catch (e) {
      // Errores de formato o estructura XML -> HTTP 400.
      if (e instanceof ErrorFormato) {
        return enviarJson(res, 400, {
          error: e.codigo,
          mensaje: e.message,
          ...(e.detalles !== undefined ? { detalles: e.detalles } : {}),
        });
      }
      // Cuerpo superior al máximo permitido -> HTTP 413.
      if (e instanceof ErrorPayloadGrande) {
        return enviarJson(res, 413, {
          error: 'PAYLOAD_DEMASIADO_GRANDE',
          mensaje: e.message,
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

// Arranque del servidor cuando se invoca directamente desde la línea de comandos.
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
