# Wrapper de Catalunya (CAT)

Servicio HTTP independiente que valida el archivo XML crudo de ONGD de Catalunya (`<registre_ongd><entitat>...</entitat></registre_ongd>`) y lo transforma a JSON estructurado.

No aplica reglas de negocio: preserva intactos los valores originales (incluidos ceros a la izquierda en `codi_postal`, nombres sin espacios, correos/URLs sin reparar y registros duplicados) para que la API de Carga y el extractor apliquen sus transformaciones posteriormente.

## Arranque

```bash
node wrappers/catalunya/server.mjs
```

Por defecto escucha en `http://127.0.0.1:3003`.

## Variables de entorno

| Variable | Descripción | Valor por defecto |
| --- | --- | --- |
| `WRAPPER_CAT_PORT` | Puerto HTTP del wrapper (prioritario frente a `PORT`). | `3003` |
| `PORT` | Puerto HTTP alternativo si `WRAPPER_CAT_PORT` no está definida. | `3003` |

Ejemplo con puerto personalizado:

```bash
WRAPPER_CAT_PORT=3013 node wrappers/catalunya/server.mjs
```

## Endpoints

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/health` | Estado del servicio y metadatos (`fuente: "CAT"`, `formato_entrada: "XML"`). |
| `GET` | `/openapi.json` | Especificación OpenAPI 3.0.3 en formato JSON. |
| `GET` | `/docs` | Documentación interactiva Swagger UI. |
| `POST` | `/api/wrapper/cat` | Recibe XML (`application/xml`, `text/xml` o `text/plain`) y devuelve el JSON estructurado. |

## Documentación interactiva

Con el servidor arrancado:

- Swagger UI: [http://127.0.0.1:3003/docs](http://127.0.0.1:3003/docs)
- OpenAPI JSON: [http://127.0.0.1:3003/openapi.json](http://127.0.0.1:3003/openapi.json)

## Ejemplo de uso con `curl`

```bash
curl -X POST http://127.0.0.1:3003/api/wrapper/cat \
  -H "Content-Type: application/xml; charset=utf-8" \
  --data-binary @data/input/Entitats_ONGD_pretty.xml
```

## Pruebas

```bash
node --test tests/wrapper-catalunya.test.mjs
```
