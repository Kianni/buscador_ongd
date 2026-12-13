# Wrapper Comunitat Valenciana (CV)

API REST independiente para validar el formato CSV crudo de la Comunitat Valenciana y convertirlo en JSON estructurado.

Este servicio **no aplica reglas de negocio** (no convierte coordenadas UTM, no normaliza municipios ni provincias, no filtra correos como `zero@gva.es`, no deduplica registros ni accede a la base de datos). Su única responsabilidad es validar la sintaxis CSV (RFC-4180) y la presencia de las columnas obligatorias para entregar los registros crudos en JSON.

## Arranque

```bash
node wrappers/valenciana/server.mjs
```

El servidor escucha por defecto en `http://127.0.0.1:3004`.

### Variables de entorno

| Variable | Descripción | Valor por defecto |
| --- | --- | --- |
| `WRAPPER_CV_PORT` | Puerto HTTP del wrapper (prioritario frente a `PORT`). | `3004` |
| `PORT` | Puerto HTTP alternativo si no se define `WRAPPER_CV_PORT`. | `3004` |

Ejemplo con puerto personalizado:

```bash
WRAPPER_CV_PORT=3014 node wrappers/valenciana/server.mjs
```

## Endpoints

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/health` | Comprueba el estado del servicio (`estado`, `servicio`, `fuente`, `formato_entrada`). |
| `GET` | `/openapi.json` | Devuelve la especificación OpenAPI 3.0.3 en formato JSON. |
| `GET` | `/docs` | Interfaz Swagger UI conectada a `/openapi.json`. |
| `POST` | `/api/wrapper/cv` | Recibe un CSV crudo (`Content-Type: text/csv` o `text/plain`) y devuelve el JSON estructurado. |

## Ejemplo con `curl`

```bash
curl -sS -X POST http://127.0.0.1:3004/api/wrapper/cv \
  -H "Content-Type: text/csv; charset=utf-8" \
  --data-binary @data/input/entidades_CV.csv
```

## Documentación interactiva

Con el servidor arrancado:

- Swagger UI: http://127.0.0.1:3004/docs
- Especificación OpenAPI: http://127.0.0.1:3004/openapi.json
