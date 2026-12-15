# Buscador de ONGD — 2ª entrega (5 APIs OpenAPI + Frontend de Carga, Búsqueda y Mapa)

Integra tres fuentes abiertas (Canarias JSON, Cataluña XML, Comunitat Valenciana CSV) en un formato común
(`Entidad → Localidad → Provincia`, ver `db/schema.sql`) mediante una arquitectura cliente-servidor con **5 APIs RESTful independientes documentadas con OpenAPI 3.0.3** y un frontend con formulario de carga, búsqueda por filtros y mapa interactivo en **OpenLayers**.
Requiere Node.js 22 o posterior.

## Arranque de las 5 APIs (2ª entrega)

Cada persona arranca la aplicación **en su propio ordenador**; no hay un servidor compartido.

```bash
cp .env.example .env      # y rellena SUPABASE_URL y la clave service_role (nunca se sube al repositorio)
npm install
npm run start:all         # arranca las 5 APIs en los puertos 3000-3004
```

También se puede arrancar cada servicio por separado en su propia terminal:

| Servicio | Comando | Puerto | OpenAPI / Swagger UI |
|---|---|---|---|
| **API de Carga** (+ frontend) | `npm run api:carga` | `3000` | `http://127.0.0.1:3000/docs` |
| **API de Búsqueda** | `npm run api:busqueda` | `3001` | `http://127.0.0.1:3001/docs` |
| **Wrapper Canarias (`CAN`)** | `npm run wrapper:can` | `3002` | `http://127.0.0.1:3002/docs` |
| **Wrapper Catalunya (`CAT`)** | `npm run wrapper:cat` | `3003` | `http://127.0.0.1:3003/docs` |
| **Wrapper Comunitat Valenciana (`CV`)** | `npm run wrapper:cv` | `3004` | `http://127.0.0.1:3004/docs` |

Interfaces web disponibles tras arrancar `npm run start:all`:
- **Formulario de carga**: `http://127.0.0.1:3000/carga` (subida de archivos, informe en pantalla, descarga del informe TXT/JSON, resultados subidos a la DB y borrado del almacén).
- **Búsqueda por filtros y mapa interactivo (OpenLayers)**: `http://127.0.0.1:3000/busqueda` (o `http://127.0.0.1:3001/busqueda`). Las dos funciones (`GET /api/busqueda` y `GET /api/mapa`) son completamente independientes entre sí.

Sin `.env`, `npm run start:all` comparte un almacén JSON local (`data/output/almacen-local.json`) entre la API de Carga y la API de Búsqueda para poder probar todo el ciclo completo sin Supabase.

## Estructura del proyecto

- `api/`: API de Carga (OpenAPI 3.0.3), orquestación con los wrappers, validación y almacenes.
- `api-busqueda/`: API de Búsqueda independiente (OpenAPI 3.0.3) con `GET /api/busqueda` (sin coordenadas) y `GET /api/mapa` (sin filtros).
- `wrappers/`: las 3 APIs independientes de transformación de entrada a JSON estructurado (`canarias/`, `catalunya/`, `valenciana/`), cada una con su `openapi.json`.
- `extractors/`: un directorio por territorio, con su código de transformación/limpieza y tablas de mapeo.
- `tools/`: lanzador unificado de las 5 APIs (`start-all.mjs`), servidor local del MVP antiguo y exportador TXT.
- `data/input/`: archivos fuente que usa la aplicación.
- `data/output/`: resultados generados y entregas.
- `lib/`, `web/`, `mvp/`, `db/` y `tests/`: utilidades compartidas, interfaces web (`carga.*` y `busqueda.*` con OpenLayers), MVP anterior, esquema y pruebas.

## Dónde están las reglas

| Qué | Dónde |
|---|---|
| Reparación de teléfonos, correos y URLs (común a todas las fuentes) | `lib/contacto.mjs` |
| Informe de errores por categoría y posibles duplicados | `lib/informe.mjs` |
| Correcciones conocidas (erratas, dominios) y sus ejemplos | `lib/correcciones.json` |
| Espacios de nombres pegados (Cataluña) | `lib/nombres.mjs` |
| Extractor Cataluña + mapping | `extractors/catalunya/extractor.js` |
| Extractor Comunitat Valenciana + mapping | `extractors/valenciana/extractor.mjs`, `extractors/valenciana/README.md` |
| Extractor Canarias + mapping | `extractors/canarias/extractor.mjs`, `extractors/canarias/README.md` |
| Geolocalización de Canarias (Selenium ) | `extractors/canarias/geocodificador.mjs` |
| Validación antes de guardar | `api/validar.mjs` |
| API (`/api/fuentes`, `/api/carga`, `/api/almacen`) | `api/server.mjs`, `api/README.md` |
| Esquema de la base de datos | `db/schema.sql` |

**Regla de reparación:** se repara solo si el resultado es válido; si no, se conserva el original y se avisa.
Cada registro se informa como rechazado, duplicado, reparado o con aviso, con categoría
(formato, faltante, rango, duplicado, semántico). Varios contactos en un campo se separan con `, `.

## Generar TXT de entrega

Después de regenerar las salidas de una fuente, exporta sus datos e informe con:

```bash
node extractors/catalunya/extractor.js
node extractors/valenciana/extractor.mjs data/input/entidades_CV.csv
node extractors/canarias/extractor.mjs
node tools/exportar-entrega.mjs CAT
node tools/exportar-entrega.mjs CV
node tools/exportar-entrega.mjs CAN
```

Al cargar Canarias o Comunitat Valenciana desde la aplicación, `GEOCODIFICAR_LOCALIZACION=1`
geolocaliza con Selenium los datos que falten en cada ejecución.
Está activado por defecto; se puede desactivar con `GEOCODIFICAR_LOCALIZACION=0`. Para generar la
geolocalización de Canarias antes de abrir la aplicación, también puedes ejecutar:

```bash
node extractors/canarias/extractor.mjs --geocodificar
```

Abre Chrome/Chromium con Selenium contra `coordenadas-gps.com`, verifica el municipio y la provincia. Las consultas de Selenium se repiten en cada carga.
Si no se obtienen CP y coordenadas
válidos, el registro se rechaza y el informe explica el motivo.

Las salidas de extractores y entregas se escriben en `data/output/`, separadas por fuente. En Canarias, las filas se agrupan por número de registro y se elige la primera con un ámbito aprobado. Las alternativas de actividad se informan como avisos; solo las filas idénticas o con diferencias ajenas al ámbito se informan como duplicados o conflictos.

## Pruebas

```bash
npm run test:entrega2     # las 5 APIs (3 wrappers, carga, búsqueda) + integración E2E
npm test                  # suite completa del repositorio
```

El MVP anterior (localStorage) sigue en `mvp/` y se arranca con `npm run start:mvp-antiguo`.
