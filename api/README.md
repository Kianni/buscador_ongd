# API de Carga de ONGD (OpenAPI 3.0.3)

```bash
npm install          # instala dependencias (fast-xml-parser, selenium-webdriver)
cp .env.example .env # rellenar SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY (opcional)
npm run api          # http://127.0.0.1:3000/carga  (Swagger UI en /docs)
```

Sin `.env` usa un almacén **en memoria** (válido para pruebas; se pierde al parar). Con Supabase, ejecute antes `db/schema.sql` en el SQL Editor.
Solo escucha en `127.0.0.1`. La clave `service_role` nunca llega al navegador.

## Flujo de arquitectura (2ª entrega)

```text
Frontend (/carga)
  └── POST /api/carga ──► API de Carga (puerto 3000)
                            ├── POST /api/wrapper/can (3002, application/json) ──► Extractor CAN
                            ├── POST /api/wrapper/cat (3003, application/xml)  ──► Extractor CAT
                            ├── POST /api/wrapper/cv  (3004, text/csv)         ──► Extractor CV
                            └── Validación común ──► Almacén (Supabase / memoria)
                                  └── Devuelve: informe + entrega (TSV/TXT) + entidades
```

1. La API lee el archivo crudo enviado en `contenido` o, si se omite, el fichero por defecto en `DATA_DIR`.
2. Envía el contenido crudo al **Wrapper HTTP** independiente de la comunidad correspondiente (`Content-Type`: `application/json`, `application/xml` o `text/csv`).
   - Si el wrapper responde `4xx` (formato o estructura inválida), la fuente termina en `estado: "error_datos"` con el mensaje del wrapper.
   - Si el wrapper no responde o devuelve `5xx` / respuesta inválida, la fuente termina en `estado: "error_wrapper"`.
3. Toma `datos.registros` del JSON estructurado devuelto por el wrapper y lo entrega al **extractor** correspondiente para aplicar las transformaciones, limpieza, deduplicación, geocodificación y validación contra el esquema común.
4. Sube las entidades válidas al almacén, escribe `Datos_<FUENTE>.txt` e `Informe_<FUENTE>.txt` en `OUTPUT_DIR` y devuelve en la respuesta HTTP los tres elementos de entrega: `informe` (+ `resumen`), `entrega: { datosTxt, informeTxt }` y `entidades`.

## Variables de entorno

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` | `3000` | Puerto de la API de Carga. |
| `USAR_WRAPPERS` | `1` (activo) | `0` desactiva la llamada HTTP a los Wrappers y ejecuta los extractores directamente sobre el archivo crudo. |
| `WRAPPER_CAN_URL` | `http://127.0.0.1:3002/api/wrapper/can` | Endpoint del Wrapper de Canarias. |
| `WRAPPER_CAT_URL` | `http://127.0.0.1:3003/api/wrapper/cat` | Endpoint del Wrapper de Catalunya. |
| `WRAPPER_CV_URL` | `http://127.0.0.1:3004/api/wrapper/cv` | Endpoint del Wrapper de Comunitat Valenciana. |
| `GEOCODIFICAR_LOCALIZACION` | `1` (activo) | `0` desactiva la geolocalización con Selenium durante la carga. |
| `DATA_DIR` | `data/input` | Carpeta de los archivos de entrada por defecto. |
| `OUTPUT_DIR` | `data/output/entrega` | Carpeta donde se guardan `Datos_<FUENTE>.txt` e `Informe_<FUENTE>.txt`. |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | *(vacío)* | Si se definen, usa Supabase; si no, usa el almacén en memoria. |

## Endpoints

| Método y ruta | Descripción |
|---|---|
| `GET /health` | Estado del servicio: `{"estado":"ok","servicio":"api-carga","almacen":"memoria|supabase"}`. |
| `GET /openapi.json` | Especificación completa **OpenAPI 3.0.3** en JSON. |
| `GET /docs` | Documentación interactiva **Swagger UI** apuntando a `/openapi.json`. |
| `GET /api/fuentes` | Fuentes (`CAT`, `CV`, `CAN`), formato, `contentType`, disponibilidad y archivo por defecto en `DATA_DIR`. |
| `GET /api/almacen/estado` | Fuentes cargadas y totales del almacén. |
| `POST /api/carga` | Cuerpo `{"fuentes":[{"fuente":"CV","contenido":"…opcional…"}]}`. Sin `contenido` usa el archivo por defecto. |
| `DELETE /api/almacen` | Vacía todo y libera el bloqueo de doble carga. Exige la cabecera `X-Confirmar: borrar`. |

Todas las rutas soportan CORS (`Access-Control-Allow-Origin: *`, `OPTIONS` → `204`). Los métodos no permitidos en rutas existentes responden `405` (`METODO_NO_PERMITIDO`) y las rutas `/api/*` desconocidas responden `404` (`NO_ENCONTRADO`).

Estados posibles por fuente en `POST /api/carga`: `cargada`, `ya_cargada`, `no_disponible`, `error_datos`, `error_wrapper`, `error_almacen` o `desconocida`.

## Garantías

- **Doble carga**: se comprueba antes de invocar al wrapper/extractor y la base de datos lo impone con clave primaria en `carga_fuente` (`FUENTE_YA_CARGADA`). Es atómico: si algo falla no queda nada a medias ni la fuente bloqueada.
- **Regla de datos**: se repara solo si el resultado queda válido; si no, se conserva el original y se informa.
- **Validación defensiva**: antes de subir al almacén se valida cada entidad contra el esquema común (`api/validar.mjs`: prefijo de fuente, enum `Ambito`, dirección, CP, coordenadas, localidad y provincia).
- **Canarias**: usa `data/input/datos-abiertos-csv-segundo-trimestre26.json`. `_U` y valores en blanco se tratan como ausentes. El ámbito se asigna con reglas deterministas por área y, para `Varios` y ciertos casos de `Voluntariado`, por la pareja exacta de área y `subarea_id`.
- **Geolocalización**: activa por defecto; `GEOCODIFICAR_LOCALIZACION=0` la desactiva. Si falta un criterio obligatorio, el registro se rechaza y el informe detalla el motivo.
