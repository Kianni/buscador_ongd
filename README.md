# Buscador de ONGD — carga de datos al almacén

Integra tres fuentes abiertas (Canarias JSON, Cataluña XML, Comunitat Valenciana CSV) en un formato común
(`Entidad → Localidad → Provincia`, ver `db/schema.sql`) y las carga en Supabase.
Requiere Node.js 22 o posterior.

## Arranque

Cada persona arranca la aplicación **en su propio ordenador**; no hay un servidor compartido.

```bash
cp .env.example .env      # y rellena SUPABASE_URL y la clave service_role (nunca se sube al repositorio)
npm install
npm start                 # http://127.0.0.1:3000/carga
```

El puerto por defecto es 3000. Si está ocupado, cada uno elige otro:

| Terminal | Comando |
|---|---|
| Bash / WSL / macOS | `PORT=3001 npm start` |
| PowerShell | `$env:PORT = 3001; npm.cmd start` |

Sin `.env` la app usa un almacén en memoria (sirve para probar, se pierde al parar).
Botones: «Cargar» (cada fuente solo una vez; una segunda carga se rechaza) y «Borrar almacén de datos»
(vacía la base de datos y permite volver a cargar).

## Estructura del proyecto

- `api/`: servidor, carga y almacenes.
- `extractors/`: un directorio por territorio, con su código y tablas de mapeo.
- `tools/`: servidor local del MVP antiguo y exportador TXT.
- `data/input/`: archivos fuente que usa la aplicación.
- `data/output/`: resultados generados y entregas.
- `lib/`, `web/`, `mvp/`, `db/` y `tests/`: utilidades compartidas, interfaz, MVP anterior, esquema y pruebas.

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
| Geolocalización de Canarias (Selenium + CartoCiudad + altitud) | `extractors/canarias/geocodificador.mjs` |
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

Abre Chrome/Chromium con Selenium contra `coordenadas-gps.com`, verifica el municipio y la provincia con
CartoCiudad y obtiene la altitud de Open-Meteo. Las consultas de Selenium se repiten en cada carga.
Si no se obtienen CP y coordenadas
válidos, el registro se rechaza y el informe explica el motivo.

Las salidas de extractores y entregas se escriben en `data/output/`, separadas por fuente. En Canarias, las filas se agrupan por número de registro y se elige la primera con un ámbito aprobado. Las alternativas de actividad se informan como avisos; solo las filas idénticas o con diferencias ajenas al ámbito se informan como duplicados o conflictos.

## Pruebas

```bash
npm test
```

El MVP anterior (localStorage) sigue en `mvp/` y se arranca con `npm run start:mvp-antiguo`.
