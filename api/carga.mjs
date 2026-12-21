/**
 * Orquestador de la lógica de carga de datos (independiente del transporte HTTP).
 *
 * Implementa el pipeline completo para cada fuente solicitada:
 * 1. Verificación de fuente conocida y control de doble carga.
 * 2. Lectura del contenido proporcionado o del fichero por defecto en disco.
 * 3. Invocación opcional al Wrapper HTTP regional (conversión cruda a JSON de registros).
 * 4. Ejecución del extractor regional (limpieza, normalización, geocodificación/IA).
 * 5. Validación final contra el esquema UML (`problemasDeEntidad`).
 * 6. Persistencia en el almacén y generación de los ficheros de entrega TXT/TSV.
 */
import { fuentePorId, leerArchivoPorDefecto } from './fuentes.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { problemasDeEntidad } from './validar.mjs';
import { ErrorAlmacen } from './almacen-memoria.mjs';
import { aTsv, textoInforme } from '../tools/exportar-entrega.mjs';

/** URLs locales por defecto para los tres microservicios wrapper regionales. */
const WRAPPER_URLS_DEFECTO = Object.freeze({
  CAN: 'http://127.0.0.1:3002/api/wrapper/can',
  CAT: 'http://127.0.0.1:3003/api/wrapper/cat',
  CV: 'http://127.0.0.1:3004/api/wrapper/cv',
});

/**
 * Envía el contenido crudo de una fuente al wrapper HTTP correspondiente para obtener
 * un array homogéneo de registros JSON sin aplicar aún reglas de negocio.
 *
 * @param {object} fuente Descriptor de la fuente (`id`, `nombre`, `contentType`).
 * @param {string} texto Contenido crudo de entrada (XML, CSV o JSON).
 * @param {object} opciones Opciones de configuración (`wrapperUrls`, `fetchFn`).
 * @returns {Promise<{ok: boolean, registros?: Array, estado?: string, mensaje?: string}>} Resultado de la llamada al wrapper.
 */
async function invocarWrapper(fuente, texto, opciones) {
  const urls = opciones.wrapperUrls ?? WRAPPER_URLS_DEFECTO;
  const url = urls[fuente.id];
  if (!url) {
    return {
      ok: false,
      estado: 'error_wrapper',
      mensaje: `No hay URL de wrapper configurada para ${fuente.nombre}.`,
    };
  }

  const fetchFn = opciones.fetchFn ?? fetch;
  let resp;
  try {
    resp = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': fuente.contentType },
      body: texto,
    });
  } catch (e) {
    return {
      ok: false,
      estado: 'error_wrapper',
      mensaje: `No se pudo conectar con el wrapper de ${fuente.nombre} (${url}): ${e.message}`,
    };
  }

  const cuerpo = await resp.json().catch(() => null);
  // Los códigos 4xx del wrapper indican datos de entrada malformados o incompatibles.
  if (resp.status >= 400 && resp.status < 500) {
    return {
      ok: false,
      estado: 'error_datos',
      mensaje: cuerpo?.mensaje || `El wrapper de ${fuente.nombre} rechazó los datos de entrada (HTTP ${resp.status}).`,
    };
  }

  // Un 5xx o una respuesta sin array `registros` se considera fallo de infraestructura del wrapper.
  if (!resp.ok || !cuerpo || !Array.isArray(cuerpo.registros)) {
    return {
      ok: false,
      estado: 'error_wrapper',
      mensaje: cuerpo?.mensaje || `Respuesta inválida del wrapper de ${fuente.nombre} (HTTP ${resp.status}).`,
    };
  }

  return { ok: true, registros: cuerpo.registros };
}

/**
 * Procesa e ingesta una única fuente dentro de una petición de carga.
 *
 * Posibles valores de `estado` en el objeto devuelto:
 * `cargada | ya_cargada | no_disponible | error_datos | error_wrapper | error_almacen | desconocida`.
 *
 * @param {object} almacen Instancia de almacén (`AlmacenMemoria`, `AlmacenArchivo` o `AlmacenSupabase`).
 * @param {{fuente: string, contenido?: string}} peticion Elemento de la lista `fuentes`.
 * @param {string} dirDatos Directorio donde buscar los ficheros de entrada por defecto.
 * @param {Set<string>} yaCargadas Conjunto mutable de IDs de fuentes ya cargadas en el almacén.
 * @param {object} [opciones={}] Opciones de ejecución (wrappers, Selenium, salida, clasificadores).
 * @returns {Promise<object>} Resultado detallado de la carga para esa fuente.
 */
async function cargarUna(almacen, peticion, dirDatos, yaCargadas, opciones = {}) {
  const fuente = fuentePorId(peticion.fuente);
  if (!fuente) return { fuente: peticion.fuente, estado: 'desconocida', mensaje: `Fuente desconocida: "${peticion.fuente}".` };
  const base = { fuente: fuente.id, nombre: fuente.nombre };
  if (typeof fuente.extraer !== 'function') return { ...base, estado: 'no_disponible', mensaje: fuente.motivoNoDisponible };

  // Bloqueo de doble carga: se comprueba antes de trabajar y la base de datos lo garantiza otra vez al insertar.
  if (yaCargadas.has(fuente.id)) {
    return { ...base, estado: 'ya_cargada', mensaje: `${fuente.nombre} ya está cargada. Borre el almacén de datos para volver a cargarla.` };
  }

  // Si la petición no incluye contenido textual inline, se lee el archivo por defecto del disco.
  let texto;
  try {
    texto = typeof peticion.contenido === 'string' && peticion.contenido !== ''
      ? peticion.contenido.replace(/^\uFEFF/, '')
      : leerArchivoPorDefecto(fuente, dirDatos);
  } catch (e) {
    return { ...base, estado: 'error_datos', mensaje: e.message };
  }

  // Paso opcional por el Wrapper HTTP para transformar el texto crudo en registros JSON homogéneos.
  let entradaExtractor = texto;
  if (opciones.usarWrappers !== false) {
    const resWrapper = await invocarWrapper(fuente, texto, opciones);
    if (!resWrapper.ok) {
      return { ...base, estado: resWrapper.estado, mensaje: resWrapper.mensaje };
    }
    entradaExtractor = resWrapper.registros;
  }

  // Extracción, limpieza, normalización y enriquecimiento (geocodificación / clasificación).
  let resultado;
  try {
    const geocodificar = opciones.geocodificarLocalizacion !== false;
    const opcionesExtractor = {
      headless: !opciones.mostrarSelenium,
      geocodificar,
      ...(opciones.geocodificador ? { geocodificador: opciones.geocodificador } : {}),
      ...(fuente.id === 'CAT' && opciones.clasificarAmbitos ? { clasificarAmbitos: opciones.clasificarAmbitos } : {}),
      ...(fuente.id === 'CAT' && opciones.clasificarAmbito !== undefined ? { clasificarAmbito: opciones.clasificarAmbito } : {}),
    };
    resultado = await fuente.extraer(entradaExtractor, opcionesExtractor);
  }
  catch (e) { return { ...base, estado: 'error_datos', mensaje: `El archivo no se pudo interpretar: ${e.message}` }; }

  // Defensa en profundidad: ninguna entidad que incumpla el esquema global llega al almacén.
  const { informe } = resultado;
  const validas = [];
  for (const e of resultado.entidades) {
    const problemas = problemasDeEntidad(e, fuente.id);
    if (problemas.length) {
      const campos = [...new Set(problemas.map(motivo =>
        motivo.startsWith('codigo_postal') ? 'codigo_postal'
          : motivo.startsWith('longitud') ? 'longitud'
            : motivo.startsWith('latitud') ? 'latitud'
              : motivo.startsWith('en_localidad') ? 'en_localidad'
                : motivo.startsWith('en_provincia') ? 'en_provincia'
                  : motivo.startsWith('ambito') ? 'ambito'
                    : motivo.startsWith('direccion') ? 'direccion'
                      : motivo.startsWith('nombre') ? 'nombre'
                      : motivo.startsWith('cod_entidad') ? 'cod_entidad' : null,
      ).filter(Boolean))];
      informe.rechazados.push({
        fila: null, id: e?.cod_entidad ?? null, campo: campos.join(', ') || null,
        categoria: 'faltante', motivo: `Registro rechazado: ${problemas.join(' ')}`,
      });
    } else validas.push(e);
  }
  informe.resumen.rechazados = informe.rechazados.length;
  informe.resumen.cargados = validas.length;

  if (validas.length === 0) {
    return { ...base, estado: 'error_datos', mensaje: 'No hay ninguna entidad válida que cargar. No se ha modificado el almacén.', resumen: informe.resumen, informe };
  }

  // Genera los textos de entrega (TSV de entidades e informe legible) antes de confirmar en el almacén.
  const entrega = {
    datosTxt: aTsv(validas),
    informeTxt: textoInforme(informe, fuente.id === 'CAN'),
  };
  try {
    const subida = await almacen.cargar(fuente.id, validas);
    yaCargadas.add(fuente.id);
    const dirSalida = opciones.dirSalida ?? path.resolve('data/output/entrega');
    await mkdir(dirSalida, { recursive: true });
    const archivos = {
      datos: path.join(dirSalida, `Datos_${fuente.id}.txt`),
      informe: path.join(dirSalida, `Informe_${fuente.id}.txt`),
    };
    await Promise.all([
      writeFile(archivos.datos, entrega.datosTxt, 'utf8'),
      writeFile(archivos.informe, entrega.informeTxt, 'utf8'),
    ]);
    return {
      ...base,
      estado: 'cargada',
      mensaje: `${validas.length} entidades cargadas. Los TXT se han guardado en output.`,
      resumen: informe.resumen,
      subida,
      informe,
      entrega,
      entidades: validas,
      archivos,
    };
  } catch (e) {
    if (e instanceof ErrorAlmacen && e.codigo === 'FUENTE_YA_CARGADA') {
      yaCargadas.add(fuente.id);
      return { ...base, estado: 'ya_cargada', mensaje: e.message };
    }
    return { ...base, estado: 'error_almacen', mensaje: e.message, resumen: informe.resumen, informe };
  }
}

/**
 * Ejecuta la carga secuencial de una o más fuentes y devuelve los resultados individuales
 * junto con el estado final actualizado del almacén.
 *
 * @param {object} almacen Objeto almacén con métodos `estado()`, `cargar()` y `borrar()`.
 * @param {{fuentes: Array<{fuente: string, contenido?: string}>, mostrarSelenium?: boolean}} peticion Cuerpo de la petición `POST /api/carga`.
 * @param {string} dirDatos Directorio donde residen los archivos de entrada por defecto.
 * @param {object} [opciones={}] Opciones globales de carga.
 * @returns {Promise<{resultados: Array<object>, estado: object}>} Resultados por fuente y estado final del almacén.
 * @throws {ErrorPeticion} Si la lista de fuentes está vacía, contiene duplicados o algún elemento carece de `fuente`.
 */
export async function cargarFuentes(almacen, peticion, dirDatos, opciones = {}) {
  const lista = peticion?.fuentes;
  if (!Array.isArray(lista) || lista.length === 0) throw new ErrorPeticion('Indique al menos una fuente en "fuentes".');
  if (new Set(lista.map(f => f?.fuente)).size !== lista.length) throw new ErrorPeticion('Hay fuentes repetidas en la petición.');
  const estado = await almacen.estado();
  const yaCargadas = new Set(estado.fuentes.map(f => f.fuente));
  const resultados = [];
  for (const item of lista) {
    if (!item || typeof item.fuente !== 'string') throw new ErrorPeticion('Cada elemento de "fuentes" necesita el campo "fuente".');
    resultados.push(await cargarUna(almacen, item, dirDatos, yaCargadas, { ...opciones, mostrarSelenium: peticion.mostrarSelenium === true }));
  }
  return { resultados, estado: await almacen.estado() };
}

/** Error de validación de la petición de entrada (se traduce a HTTP 400). */
export class ErrorPeticion extends Error {}
