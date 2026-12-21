/**
 * @fileoverview Servidor HTTP independiente del Wrapper de Canarias (CAN).
 * Expone endpoints para comprobación de estado, especificación OpenAPI,
 * documentación Swagger UI y validación/conversión de JSON de Canarias.
 * Sin dependencias externas: ejecutar con `node wrappers/canarias/server.mjs`.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertirCAN, ErrorFormato } from './wrapper.mjs';

/** Directorio absoluto donde reside este módulo. @type {string} */
const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
/** Ruta al archivo de especificación OpenAPI del wrapper de Canarias. @type {string} */
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');
/** Límite máximo por defecto del cuerpo de la petición HTTP (10 MiB). @type {number} */
const MAX_BYTES_DEFECTO = 10 * 1024 * 1024;
/** Tipos MIME aceptados en el endpoint de conversión. @type {Set<string>} */
const CONTENT_TYPES_ACEPTADOS = new Set(['application/json', 'text/plain']);

/** Cabeceras CORS comunes para permitir peticiones desde clientes web y Swagger UI. @type {Record<string, string>} */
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

/** Documento HTML estático que carga Swagger UI apuntando a `/openapi.json`. @type {string} */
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

/**
 * Error HTTP controlado para mapear fallos de protocolo (405, 413, 415, etc.)
 * a respuestas JSON estructuradas.
 */
class ErrorHttp extends Error {
  /**
   * @param {number} estado - Código de estado HTTP.
   * @param {string} codigo - Código de error de aplicación.
   * @param {string} mensaje - Mensaje descriptivo del error.
   * @param {Record<string, string>} [cabeceras={}] - Cabeceras HTTP adicionales (p. ej. `Allow`).
   */
  constructor(estado, codigo, mensaje, cabeceras = {}) {
    super(mensaje);
    this.name = 'ErrorHttp';
    this.estado = estado;
    this.codigo = codigo;
    this.cabeceras = cabeceras;
  }
}

/**
 * Extrae el tipo MIME normalizado (en minúsculas y sin parámetros como `; charset=utf-8`)
 * de la cabecera `Content-Type`.
 *
 * @param {string|string[]|undefined} cabecera - Valor bruto de la cabecera `Content-Type`.
 * @returns {string} Tipo MIME normalizado o cadena vacía.
 */
function tipoContenidoDe(cabecera) {
  return String(cabecera ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Lee el flujo del cuerpo de la petición HTTP aplicando un límite máximo de bytes.
 * Si se supera el límite, descarta los trozos acumulados y lanza un error HTTP 413.
 *
 * @param {import('node:http').IncomingMessage} req - Petición HTTP entrante.
 * @param {number} maxBytes - Tamaño máximo permitido en bytes.
 * @returns {Promise<Buffer>} Cuerpo completo de la petición como Buffer.
 * @throws {ErrorHttp} Con estado 413 si el cuerpo excede `maxBytes`.
 */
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

/** Mapa de métodos HTTP permitidos por ruta para la cabecera `Allow` en respuestas 405. @type {Record<string, string>} */
const METODOS_POR_RUTA = {
  '/health': 'GET, OPTIONS',
  '/openapi.json': 'GET, OPTIONS',
  '/docs': 'GET, OPTIONS',
  '/api/wrapper/can': 'POST, OPTIONS',
};

/**
 * Crea e inicializa la instancia del servidor HTTP del wrapper de Canarias.
 *
 * @param {object} [opciones={}] - Opciones de configuración del servidor.
 * @param {number} [opciones.maxBytes=MAX_BYTES_DEFECTO] - Límite máximo del payload en bytes.
 * @returns {import('node:http').Server} Instancia del servidor HTTP lista para escuchar peticiones.
 */
export function crearServidor(opciones = {}) {
  const maxBytes = opciones.maxBytes ?? MAX_BYTES_DEFECTO;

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
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      // Respuesta a peticiones preflight CORS.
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
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /health.`, { Allow: METODOS_POR_RUTA['/health'] });
        }
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'wrapper-canarias',
          fuente: 'CAN',
          formato_entrada: 'JSON',
        });
      }

      // Endpoint que sirve la especificación OpenAPI en JSON.
      if (ruta === '/openapi.json') {
        if (metodo !== 'GET') {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', `El método ${metodo} no está permitido en /openapi.json.`, { Allow: METODOS_POR_RUTA['/openapi.json'] });
        }
        const especificacion = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, CABECERAS_JSON);
        return res.end(especificacion);
      }

      // Endpoint que sirve la interfaz interactiva Swagger UI.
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

      // Endpoint principal del wrapper: valida Content-Type, lee el cuerpo y convierte/valida el JSON CAN.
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

      // Cualquier otra ruta devuelve 404.
      return enviarJson(res, 404, {
        error: 'NO_ENCONTRADO',
        mensaje: `Ruta no encontrada: ${ruta}`,
      });
    } catch (error) {
      // Errores de validación del formato/esquema CAN -> HTTP 400.
      if (error instanceof ErrorFormato) {
        const cuerpo = { error: error.codigo, mensaje: error.message };
        if (error.detalles !== undefined) cuerpo.detalles = error.detalles;
        return enviarJson(res, 400, cuerpo);
      }
      // Errores HTTP controlados (405, 413, 415) -> estado correspondiente.
      if (error instanceof ErrorHttp) {
        return enviarJson(res, error.estado, { error: error.codigo, mensaje: error.message }, error.cabeceras);
      }
      // Errores no controlados -> HTTP 500.
      console.error(error);
      return enviarJson(res, 500, {
        error: 'ERROR_INTERNO',
        mensaje: 'Error interno del servidor.',
      });
    }
  });
}

// Arranque autónomo cuando el archivo se ejecuta directamente con Node.js.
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
