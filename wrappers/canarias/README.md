# Wrapper de Canarias (CAN)

API REST independiente para validar el fichero JSON crudo del registro abierto de entidades de Canarias y devolver sus registros estructurados sin aplicar reglas de negocio (no elimina marcadores `_U`, no normaliza textos ni municipios, no deduplica, no geocodifica ni accede a base de datos).

## Arranque

No requiere dependencias externas (usa únicamente módulos nativos de Node.js):

```bash
node wrappers/canarias/server.mjs
```

El servidor escucha en `127.0.0.1` en el puerto `3002` por defecto.

## Variables de entorno

| Variable | Descripción | Valor por defecto |
| --- | --- | --- |
| `WRAPPER_CAN_PORT` | Puerto HTTP específico del wrapper (prioritario sobre `PORT`). | `3002` |
| `PORT` | Puerto HTTP alternativo si no se define `WRAPPER_CAN_PORT`. | `3002` |

Ejemplo con puerto personalizado:

```bash
WRAPPER_CAN_PORT=3012 node wrappers/canarias/server.mjs
```

## Endpoints

- `GET /health`: devuelve el estado del servicio (`{ "estado": "ok", "servicio": "wrapper-canarias", "fuente": "CAN", "formato_entrada": "JSON" }`).
- `GET /openapi.json`: sirve la especificación OpenAPI 3.0.3 (`wrappers/canarias/openapi.json`).
- `GET /docs`: interfaz Swagger UI conectada a `/openapi.json`.
- `POST /api/wrapper/can`: valida y envuelve el JSON crudo de Canarias. Acepta `Content-Type: application/json` o `text/plain` (límite por defecto: 10 MB).

## Documentación interactiva

Con el servidor arrancado:

- Swagger UI: `http://127.0.0.1:3002/docs`
- Especificación OpenAPI: `http://127.0.0.1:3002/openapi.json`

## Ejemplo de uso con `curl`

```bash
curl -sS -X POST http://127.0.0.1:3002/api/wrapper/can \
  -H "Content-Type: application/json" \
  --data-binary @data/input/datos-abiertos-csv-segundo-trimestre26.json
```

También es posible comprobar el estado del servicio:

```bash
curl -sS http://127.0.0.1:3002/health
```
