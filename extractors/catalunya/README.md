# Extractor de entidades de Catalunya

`extractor.js` convierte un archivo XML del registro de entidades ONGD de Catalunya al esquema JSON global del proyecto.

## Requisitos

- Node.js instalado.
- Dependencias instaladas en esta carpeta (`npm install`), incluida `fast-xml-parser`.
- El XML de entrada está en `data/input/`; `municipios_catalunya.csv` acompaña al extractor.

## Uso

Desde la raíz del proyecto, ejecuta:

```bash
node extractors/catalunya/extractor.js
```

El programa pedirá el nombre del archivo XML. Puedes escribirlo con o sin la extensión `.xml`, por ejemplo:

```text
Entitats_ONGD_pretty.xml
```

El resultado y el informe se guardan en `data/output/catalunya/`.

## Qué transforma

- Lee las entidades XML (`registre_ongd/entitat`) y las convierte a una lista de objetos JSON.
- Normaliza teléfonos, correos y direcciones web.
- Busca municipios y códigos oficiales en `municipios_catalunya.csv`.
- Si no encuentra el municipio, intenta deducir la provincia a partir del prefijo del código postal.
- Completa el esquema global con campos sin equivalencia en el origen como `null`.

El CSV debe incluir las columnas `municipi_xml`, `nombre_oficial`, `codigo_ine`, `provincia_codigo` y `provincia_nombre`.

## Archivos

- `extractor.js`: lógica de extracción y conversión.
- `municipios_catalunya.csv`: correspondencias de municipios y códigos oficiales.
- `*.xml`: fichero de entrada indicado al ejecutar el programa.
- `*.json`: resultado generado con el mismo nombre base del XML.

---

# Catalonia entity extractor

`extractor.js` converts an XML file from Catalonia's NGO registry into the project's global JSON schema.

## Requirements

- Node.js installed.
- Dependencies installed in this folder (`npm install`), including `fast-xml-parser`.
- The XML input is in `data/input/`; `municipios_catalunya.csv` stays next to the extractor.

## Usage

From the project root, run:

```bash
node extractors/catalunya/extractor.js
```

The program will ask for the XML filename. You can enter it with or without the `.xml` extension, for example:

```text
Entitats_ONGD_pretty.xml
```

The output and report are saved in `data/output/catalunya/`.

## What it converts

- Reads the XML entities (`registre_ongd/entitat`) and converts them into a list of JSON objects.
- Normalizes phone numbers, email addresses, and website URLs.
- Looks up municipalities and official codes in `municipios_catalunya.csv`.
- If a municipality is not found, attempts to determine the province from the postal code prefix.
- Fills fields with no equivalent in the source, such as `null`, to match the global schema.

The CSV must include the columns `municipi_xml`, `nombre_oficial`, `codigo_ine`, `provincia_codigo`, and `provincia_nombre`.

## Files

- `extractor.js`: extraction and conversion logic.
- `municipios_catalunya.csv`: municipality names and official code mappings.
- `*.xml`: input file selected when running the program.
- `*.json`: output generated with the same base name as the XML file.
