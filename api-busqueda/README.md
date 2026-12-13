# API de Búsqueda de ONGD

API REST independiente para consultar el almacén unificado del Buscador de ONGD siguiendo la arquitectura de la 2ª entrega y el contrato **OpenAPI 3.0.3**.

Implementa **dos funciones completamente independientes** que no interactúan entre sí:

1. **Búsqueda por filtros (`GET /api/busqueda`)**: recibe filtros por query string (combinables con `AND`) y devuelve únicamente información descriptiva y administrativa de las entidades (**nunca** devuelve `latitud` ni `longitud`).
2. **Mapa sin filtros (`GET /api/mapa`)**: consulta todos los registros geolocalizados de la base de datos sin filtros, devolviendo exclusivamente los 8 campos esenciales para pintar marcadores y etiquetas/popups en **OpenLayers**. Rechaza con `400` cualquier parámetro de consulta para reforzar la separación con la búsqueda.

Además incluye un catálogo auxiliar (`GET /api/busqueda/filtros`) para poblar los desplegables del formulario de búsqueda.

## Arranque

No requiere dependencias externas (usa únicamente módulos nativos de Node.js):

```bash
node api-busqueda/server.mjs
```

El servidor escucha en `127.0.0.1` en el puerto `3001` por defecto. Si no se definen `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`, arranca en modo `memoria`.

## Variables de entorno

| Variable | Descripción | Valor por defecto |
| --- | --- | --- |
| `API_BUSQUEDA_PORT` | Puerto HTTP específico de la API de Búsqueda (prioritario). | `3001` |
| `BUSQUEDA_PORT` | Alias alternativo de puerto si no se define `API_BUSQUEDA_PORT`. | `3001` |
| `PORT` | Puerto alternativo si no se definen los anteriores. | `3001` |
| `SUPABASE_URL` | URL base del proyecto Supabase (PostgREST). | *(modo memoria)* |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave `service_role` de Supabase para lectura desde servidor. | *(modo memoria)* |

Ejemplo con puerto personalizado:

```bash
API_BUSQUEDA_PORT=3011 node api-busqueda/server.mjs
```

## Endpoints

- `GET /health`: devuelve `{ "estado": "ok", "servicio": "api-busqueda", "almacen": "supabase" | "memoria" }`.
- `GET /openapi.json`: sirve la especificación OpenAPI 3.0.3 (`api-busqueda/openapi.json`).
- `GET /docs`: interfaz Swagger UI conectada a `/openapi.json`.
- `GET /api/busqueda`: búsqueda por filtros opcionales (`q`, `nombre`, `ambito`, `provincia`, `localidad`, `codigo_postal`, `fuente`, `limite`, `desplazamiento`). Nunca incluye `latitud` ni `longitud`.
- `GET /api/busqueda/filtros`: devuelve `ambitos`, `fuentes`, `provincias` y `localidades` ordenados.
- `GET /api/mapa`: devuelve todos los puntos con coordenadas válidas (sin filtros) con exactamente 8 campos esenciales (`cod_entidad`, `nombre`, `ambito`, `direccion`, `localidad`, `provincia`, `latitud`, `longitud`).

## Documentación interactiva

Con el servidor arrancado:

- Swagger UI: `http://127.0.0.1:3001/docs`
- Especificación OpenAPI: `http://127.0.0.1:3001/openapi.json`

## Ejemplos con `curl`

```bash
# Comprobar estado del servicio
curl -sS http://127.0.0.1:3001/health

# Buscar entidades de discapacidad en la provincia de Valencia (código 46)
curl -sS "http://127.0.0.1:3001/api/busqueda?ambito=DISCAPACIDAD&provincia=46&limite=10"

# Obtener catálogo de filtros para los desplegables
curl -sS http://127.0.0.1:3001/api/busqueda/filtros

# Obtener todos los puntos para el mapa OpenLayers (sin filtros)
curl -sS http://127.0.0.1:3001/api/mapa
```
