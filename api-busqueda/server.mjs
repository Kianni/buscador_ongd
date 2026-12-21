/**
 * Servidor HTTP independiente de la API de Búsqueda.
 *
 * Expone los endpoints de solo lectura (`GET`) para búsqueda filtrada (`/api/busqueda`),
 * catálogo de filtros disponibles (`/api/busqueda/filtros`), puntos geolocalizados para
 * el mapa (`/api/mapa`), estado de salud (`/health`) y documentación OpenAPI (`/openapi.json`, `/docs`).
 * Implementado directamente sobre `node:http` sin dependencias externas.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarConfig } from './config.mjs';
import { ErrorRepositorio, RepositorioArchivo, RepositorioMemoria, RepositorioSupabase } from './repositorio.mjs';
import {
  ejecutarBusqueda,
  ejecutarMapa,
  ErrorParametro,
  obtenerFiltrosDisponibles,
} from './busqueda.mjs';

const DIR_ACTUAL = path.dirname(fileURLToPath(import.meta.url));
const RUTA_OPENAPI = path.join(DIR_ACTUAL, 'openapi.json');

const CABECERAS_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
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
  <title>API de Búsqueda de ONGD — OpenAPI</title>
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

/** Mapeo entre códigos de error de repositorio y códigos de estado HTTP. */
const ESTADO_ERROR_REPOSITORIO = {
  SIN_CONEXION: 502,
  ERROR_ALMACEN: 502,
  CLAVE_NO_VALIDA: 500,
};

/** Lista blanca de rutas válidas; todas admiten únicamente `GET` y `OPTIONS`. */
const RUTAS_GET = new Set([
  '/health',
  '/openapi.json',
  '/docs',
  '/api/busqueda',
  '/api/busqueda/filtros',
  '/api/mapa',
]);

/** Error HTTP interno para respuestas controladas (p. ej. 405 Method Not Allowed). */
class ErrorHttp extends Error {
  constructor(estado, codigo, mensaje, cabeceras = {}) {
    super(mensaje);
    this.name = 'ErrorHttp';
    this.estado = estado;
    this.codigo = codigo;
    this.cabeceras = cabeceras;
  }
}

/**
 * Selecciona el repositorio de lectura adecuado según la configuración:
 * Supabase si hay credenciales, archivo JSON compartido si `localDbFile` está definido,
 * o memoria RAM en caso contrario.
 *
 * @param {object} config Configuración cargada por `cargarConfig`.
 * @returns {RepositorioSupabase|RepositorioArchivo|RepositorioMemoria} Instancia del repositorio.
 */
export function crearRepositorio(config) {
  if (config?.supabaseUrl && config?.supabaseClave) {
    return new RepositorioSupabase({ url: config.supabaseUrl, clave: config.supabaseClave });
  }
  if (config?.localDbFile) {
    return new RepositorioArchivo(config.localDbFile);
  }
  return new RepositorioMemoria();
}

/**
 * Crea la instancia del servidor HTTP de la API de Búsqueda sin vincular el puerto todavía.
 *
 * @param {object} [config=cargarConfig()] Configuración de la API.
 * @param {object} [repositorio=crearRepositorio(config)] Repositorio inyectable (útil para tests).
 * @returns {http.Server} Servidor HTTP listo para `.listen()`.
 */
export function crearServidor(config = cargarConfig(), repositorio = crearRepositorio(config)) {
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

      if (!RUTAS_GET.has(ruta)) {
        return enviarJson(res, 404, {
          error: 'NO_ENCONTRADO',
          mensaje: `Ruta no encontrada: ${ruta}`,
        });
      }

      if (metodo !== 'GET') {
        throw new ErrorHttp(
          405,
          'METODO_NO_PERMITIDO',
          `El método ${metodo} no está permitido en ${ruta}.`,
          { Allow: 'GET, OPTIONS' },
        );
      }

      if (ruta === '/health') {
        return enviarJson(res, 200, {
          estado: 'ok',
          servicio: 'api-busqueda',
          almacen: repositorio.tipo,
        });
      }

      if (ruta === '/openapi.json') {
        const especificacion = await fs.readFile(RUTA_OPENAPI, 'utf8');
        res.writeHead(200, CABECERAS_JSON);
        return res.end(especificacion);
      }

      if (ruta === '/docs') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...CABECERAS_CORS,
        });
        return res.end(HTML_DOCS);
      }

      if (ruta === '/api/busqueda') {
        return enviarJson(res, 200, await ejecutarBusqueda(repositorio, url.searchParams));
      }

      if (ruta === '/api/busqueda/filtros') {
        return enviarJson(res, 200, await obtenerFiltrosDisponibles(repositorio));
      }

      if (ruta === '/api/mapa') {
        return enviarJson(res, 200, await ejecutarMapa(repositorio, url.searchParams));
      }
    } catch (error) {
      if (error instanceof ErrorParametro) {
        const cuerpo = { error: error.codigo, mensaje: error.message };
        if (error.detalles !== undefined) cuerpo.detalles = error.detalles;
        return enviarJson(res, 400, cuerpo);
      }
      if (error instanceof ErrorHttp) {
        return enviarJson(res, error.estado, { error: error.codigo, mensaje: error.message }, error.cabeceras);
      }
      if (error instanceof ErrorRepositorio) {
        return enviarJson(res, ESTADO_ERROR_REPOSITORIO[error.codigo] ?? 500, {
          error: error.codigo,
          mensaje: error.message,
        });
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
  const config = cargarConfig();
  const repositorio = crearRepositorio(config);
  const servidor = crearServidor(config, repositorio);
  servidor.on('error', error => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `El puerto ${config.puerto} está ocupado. Use otro: API_BUSQUEDA_PORT=3011 node api-busqueda/server.mjs`
        : error.message,
    );
    process.exitCode = 1;
  });
  servidor.listen(config.puerto, '127.0.0.1', () => {
    console.log(`API de Búsqueda de ONGD: http://127.0.0.1:${config.puerto}`);
    console.log(`Documentación OpenAPI: http://127.0.0.1:${config.puerto}/docs`);
    console.log(
      repositorio.tipo === 'supabase'
        ? `Almacén: Supabase (${config.supabaseUrl})`
        : repositorio.tipo === 'archivo'
          ? `Almacén: ARCHIVO LOCAL COMPARTIDO (${config.localDbFile})`
          : 'Almacén: EN MEMORIA (sin SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY en .env).',
    );
  });
}
