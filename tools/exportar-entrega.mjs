/**
 * @fileoverview Utilidad de exportación para generar los ficheros de texto plano
 * (`Datos_<FUENTE>.txt` en formato TSV e `Informe_<FUENTE>.txt`) a partir de las
 * salidas JSON generadas por los extractores.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Rutas relativas a los JSON de datos e informe por cada fuente soportada. */
const FUENTES = {
  CAT: {
    datos: 'data/output/catalunya/Entitats_ONGD_pretty.json',
    informe: 'data/output/catalunya/Entitats_ONGD_pretty.informe.json',
  },
  CV: {
    datos: 'data/output/valenciana/entidades_CV.json',
    informe: 'data/output/valenciana/entidades_CV.informe.json',
  },
  CAN: {
    datos: 'data/output/canarias/entidades_CAN.json',
    informe: 'data/output/canarias/entidades_CAN.informe.json',
  },
};

/**
 * Serializa una lista de entidades canónicas a formato tabular TSV (separado por tabuladores),
 * aplanando los campos anidados `en_localidad` y `en_provincia`.
 *
 * @param {Array<object>} entidades - Lista de entidades normalizadas.
 * @returns {string} Contenido TSV con cabecera en la primera línea.
 */
export function aTsv(entidades) {
  const columnas = [
    'cod_entidad', 'nombre', 'ambito', 'direccion', 'codigo_postal',
    'longitud', 'latitud', 'descripcion', 'contacto', 'url',
    'en_localidad.codigo', 'en_localidad.nombre',
    'en_localidad.en_provincia.codigo', 'en_localidad.en_provincia.nombre',
  ];
  const celda = v => String(v ?? '');
  const filas = entidades.map(e => {
    const l = e.en_localidad;
    const p = l.en_provincia;
    return [
      e.cod_entidad, e.nombre, e.ambito, e.direccion, e.codigo_postal,
      e.longitud, e.latitud, e.descripcion, e.contacto, e.url,
      l.codigo, l.nombre, p.codigo, p.nombre,
    ].map(celda).join('\t');
  });
  return [columnas.join('\t'), ...filas].join('\n');
}

/**
 * Formatea un objeto de informe ETL en texto legible por secciones.
 *
 * @param {object} informe - Objeto JSON del informe de extracción.
 * @param {boolean} incluirIncidenciasCanarias - Si es `true`, añade secciones detalladas específicas de Canarias (duplicados, avisos, marcadores, vacíos).
 * @returns {string} Texto completo del informe listo para escribir en archivo.
 */
export function textoInforme(informe, incluirIncidenciasCanarias) {
  const secciones = [
    'Resumen:',
    JSON.stringify(informe.resumen, null, 2),
    'Registros Reparados:',
    JSON.stringify(informe.reparados ?? [], null, 2),
    'Registros Rechazados:',
    JSON.stringify(informe.rechazados ?? [], null, 2),
  ];

  if (Array.isArray(informe.geolocalizacion) && informe.geolocalizacion.length) {
    secciones.push(
      'Geolocalización:',
      JSON.stringify(informe.geolocalizacion, null, 2),
    );
  }

  if (incluirIncidenciasCanarias) {
    secciones.push(
      'Registros Duplicados:',
      JSON.stringify(informe.duplicados ?? [], null, 2),
      'Avisos:',
      JSON.stringify(informe.avisos ?? [], null, 2),
      'Marcadores sin dato:',
      JSON.stringify(informe.marcadores_sin_dato ?? {}, null, 2),
      'Campos vacíos:',
      JSON.stringify(informe.campos_vacios ?? {}, null, 2),
      'Sin dato en origen:',
      JSON.stringify(informe.sin_dato_en_origen ?? {}, null, 2),
    );
  }

  return secciones.join('\n\n');
}

/**
 * Lee los JSON de salida de una fuente y genera `Datos_<FUENTE>.txt` e `Informe_<FUENTE>.txt`
 * dentro de `data/output/entrega/`.
 *
 * @param {string} origen - Código de fuente ('CAT', 'CV' o 'CAN').
 * @param {{ raiz?: string }} [opciones] - Directorio raíz desde el que resolver rutas.
 * @returns {{ datos: string, informe: string }} Rutas absolutas de los archivos generados.
 * @throws {Error} Si `origen` no corresponde a ninguna fuente válida.
 */
export function exportarEntrega(origen, { raiz = process.cwd() } = {}) {
  const fuente = String(origen ?? '').toUpperCase();
  const archivos = FUENTES[fuente];
  if (!archivos) throw new Error('Indique una fuente válida: CAT, CV o CAN.');

  const entidades = JSON.parse(readFileSync(path.join(raiz, archivos.datos), 'utf8'));
  const informe = JSON.parse(readFileSync(path.join(raiz, archivos.informe), 'utf8'));
  const directorio = path.join(raiz, 'data/output/entrega');
  mkdirSync(directorio, { recursive: true });

  const datos = path.join(directorio, `Datos_${fuente}.txt`);
  const informeTxt = path.join(directorio, `Informe_${fuente}.txt`);
  writeFileSync(datos, aTsv(entidades), 'utf8');
  writeFileSync(informeTxt, textoInforme(informe, fuente === 'CAN'), 'utf8');
  return { datos, informe: informeTxt };
}

// Punto de entrada CLI cuando el módulo se ejecuta directamente desde Node.js.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const archivos = exportarEntrega(process.argv[2]);
    console.log(`Datos: ${archivos.datos}\nInforme: ${archivos.informe}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
