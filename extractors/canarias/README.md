# Extractor de Canarias

Convierte `data/input/datos-abiertos-csv-segundo-trimestre26.json` al formato de entidad usado por la API.

```bash
node extractors/canarias/extractor.mjs
node tools/exportar-entrega.mjs CAN
```

El extractor genera `data/output/canarias/entidades_CAN.json` y
`entidades_CAN.informe.json`. Por defecto no llama a servicios externos; con `--geocodificar`
usa Selenium y servicios web (ver más abajo).

## Reglas de datos

- `numero_registro` es la clave (`CAN:<numero_registro>`). Si se repite, se elige la primera fila con un ámbito aprobado. Las alternativas de área/subárea quedan como avisos; las filas idénticas y las diferencias en otros datos se informan como duplicados o conflictos.
- Se mapean `Discapacidad`, `Exclusión Social`, `Tercera Edad`, `Menores Y Juventud`, `Mujer`, `Voluntariado` y `Drogodependencia`. `Varios` se resuelve por subárea; si no hay equivalencia aprobada, la API intenta clasificarlo con IA y lo rechaza si no obtiene un ámbito válido. También se rechazan registros sin denominación o dirección.
- `_U` y campos en blanco se tratan como ausentes. Nunca se copian como valores de teléfono, URL o dirección.
- Los nombres de municipio y provincia son obligatorios. Si faltan, se rechaza la fila y se informa; no se inventa una localidad. La provincia canaria puede recuperarse del prefijo municipal `35` o `38`.
- El municipio se contrasta con `municipios_can.csv` por nombre oficial, alias o cÃ³digo INE. Si hay una coincidencia, se normalizan el cÃ³digo, el nombre oficial y la provincia, y se registra la reparaciÃ³n.
- La fuente no trae código postal, coordenadas ni correo electrónico. Sin `--geocodificar` se dejan a `null` y se cuentan en `sin_dato_en_origen`. Direcciones fuera del archipiélago no necesitan isla.
- Los valores originales de área y subárea se conservan en `descripcion`; la URL o el teléfono que no se puedan validar se conservan con aviso.

## Geolocalización con Selenium

```bash
node extractors/canarias/extractor.mjs --geocodificar
```

El modo `--geocodificar` abre Chrome/Chromium (Selenium), busca cada dirección en
`coordenadas-gps.com` usando municipio, provincia y dirección.
Si no se consigue CP o coordenadas válidas, la entidad se rechaza y el motivo queda en
`informe.geolocalizacion` y `informe.rechazados`.

La API geolocaliza automáticamente Canarias y Comunitat Valenciana al cargar.

El informe incluye rechazos, duplicados, reparaciones, avisos, marcadores y campos ausentes. La entrega TXT se genera en `data/output/entrega/`.
