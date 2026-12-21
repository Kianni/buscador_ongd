/**
 * @fileoverview Lógica de cliente para la interfaz de carga de fuentes de datos de ONGD.
 * Gestiona la consulta de fuentes disponibles, la ejecución de cargas a través de la API de Carga,
 * la visualización de informes de calidad/reparación/duplicados, la descarga de entregables
 * y el vaciado del almacén.
 *
 * Seguridad XSS: todo el texto procedente de los datos se inserta mediante `textContent`
 * (nunca `innerHTML`).
 */

/**
 * Atajo para obtener un elemento del DOM por su identificador.
 * @param {string} id - Identificador del elemento HTML.
 * @returns {HTMLElement | null} Elemento encontrado o `null`.
 */
const $ = id => document.getElementById(id);

/**
 * Crea un elemento del DOM asignándole propiedades y añadiendo nodos hijos de forma segura.
 *
 * @param {string} etiqueta - Nombre de la etiqueta HTML a crear.
 * @param {Record<string, any>} [props={}] - Propiedades a asignar sobre el nodo creado (p. ej. `className`, `textContent`, `onclick`).
 * @param {...(Node | string | null | undefined | Array<Node | string | null | undefined>)} hijos - Nodos o textos hijos; los valores nulos o indefinidos se ignoran.
 * @returns {HTMLElement} Elemento DOM construido.
 */
const el = (etiqueta, props = {}, ...hijos) => {
  const nodo = Object.assign(document.createElement(etiqueta), props);
  for (const h of hijos.flat()) if (h !== null && h !== undefined) nodo.append(h);
  return nodo;
};

/**
 * Estado global de la vista de carga.
 * @type {{ fuentes: Array<object>, almacen: object | null, ocupado: boolean }}
 */
const estado = { fuentes: [], almacen: null, ocupado: false };

/**
 * Etiquetas legibles para las categorías de incidencias del extractor/validador.
 * @type {Record<string, string>}
 */
const TIPOS = { formato: 'Formato', faltante: 'Faltante', rango: 'Fuera de rango', duplicado: 'Duplicado', semantico: 'Semántico' };

/**
 * Etiquetas legibles para los posibles estados resultado de cargar una fuente.
 * @type {Record<string, string>}
 */
const ETIQUETAS = {
  cargada: 'Cargada',
  ya_cargada: 'Ya cargada',
  no_disponible: 'No disponible',
  error_datos: 'Error en los datos',
  error_wrapper: 'Error de wrapper',
  error_almacen: 'Error del almacén',
  desconocida: 'Desconocida',
};

/**
 * Determina la URL base de la API de Carga siguiendo este orden de prioridad:
 * 1. Parámetro de consulta `?api=...` en la URL actual.
 * 2. Configuración inyectada en `window.__ONGD_CONFIG__?.apiCargaUrl` (desde `/config.js`).
 * 3. Ruta relativa vacía si la página se sirve directamente desde el puerto `3000`.
 * 4. Mismo protocolo y host actual apuntando al puerto `3000`.
 *
 * @returns {string} URL base sin barra diagonal final (o cadena vacía si es el mismo origen).
 */
function resolverBaseApiCarga() {
  const params = new URLSearchParams(window.location.search);
  const explicita = params.get('api');
  if (explicita) return explicita.replace(/\/+$/, '');
  const configurada = window.__ONGD_CONFIG__?.apiCargaUrl;
  if (configurada) return String(configurada).replace(/\/+$/, '');
  if (window.location.port === '3000') return '';
  const host = window.location.hostname || '127.0.0.1';
  return `${window.location.protocol === 'https:' ? 'https' : 'http'}://${host}:3000`;
}

/**
 * URL base resuelta de la API de Carga.
 * @type {string}
 */
const API_CARGA = resolverBaseApiCarga();

/** Enlace opcional a la documentación OpenAPI (`/docs`) de la API de Carga. */
const enlaceOpenApi = $('enlace-openapi-carga');
if (enlaceOpenApi) enlaceOpenApi.href = `${API_CARGA || window.location.origin}/docs`;

/**
 * Realiza una petición HTTP JSON contra la API de Carga y valida la respuesta.
 *
 * @param {string} metodo - Método HTTP (`GET`, `POST`, `DELETE`, etc.).
 * @param {string} ruta - Ruta relativa del endpoint (p. ej. `/api/fuentes`).
 * @param {object} [cuerpo] - Cuerpo opcional a serializar como JSON.
 * @param {Record<string, string>} [cabeceras={}] - Cabeceras HTTP adicionales.
 * @returns {Promise<any>} Respuesta JSON parseada.
 * @throws {Error} Si la respuesta HTTP no es satisfactoria (`!r.ok`).
 */
async function api(metodo, ruta, cuerpo, cabeceras = {}) {
  const r = await fetch(`${API_CARGA}${ruta}`, {
    method: metodo,
    headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...cabeceras },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.mensaje ?? `Error ${r.status}`);
  return datos;
}

/**
 * Devuelve el conjunto de identificadores de fuentes que ya constan como cargadas en el almacén.
 * @returns {Set<string>} Conjunto de IDs de fuentes cargadas.
 */
const cargadas = () => new Set((estado.almacen?.fuentes ?? []).map(f => f.fuente));

/**
 * Devuelve las fuentes disponibles que todavía no han sido cargadas y pueden seleccionarse.
 * @returns {Array<object>} Lista de fuentes seleccionables.
 */
const seleccionables = () => estado.fuentes.filter(f => f.disponible && !cargadas().has(f.id));

/**
 * Obtiene los identificadores de las fuentes actualmente marcadas en el formulario.
 * @returns {Array<string>} Lista de IDs seleccionados.
 */
const marcadas = () => [...document.querySelectorAll('input[name="fuente"]:checked')].map(i => i.value);

/**
 * Actualiza el indicador visual del estado del almacén (tipo de backend y totales actuales).
 * @returns {void}
 */
function pintarAlmacen() {
  const t = estado.almacen?.totales;
  const nodo = $('almacen');
  const tipo = estado.almacen?.almacen;
  // Los almacenes locales (memoria o archivo) muestran un estilo de aviso al no usar Supabase.
  const local = tipo === 'memoria' || tipo === 'archivo';
  nodo.className = `almacen${local ? ' aviso' : ''}`;
  const etiqueta = tipo === 'supabase'
    ? 'Supabase'
    : tipo === 'archivo'
      ? 'local compartido (sin Supabase configurado)'
      : 'en memoria (sin Supabase configurado; se pierde al parar el servidor)';
  nodo.textContent = `Almacén: ${etiqueta} · ` +
    (t ? `${t.entidades} entidades, ${t.localidades} localidades, ${t.provincias} provincias` : 'sin datos');
}

/**
 * Renderiza la lista de casillas de selección de fuentes preservando la selección previa
 * de aquellas fuentes que sigan siendo seleccionables.
 * @returns {void}
 */
function pintarFuentes() {
  const ya = cargadas();
  const contenedor = $('lista-fuentes');
  const seleccion = new Set(marcadas());
  contenedor.replaceChildren();
  for (const f of estado.fuentes) {
    const usable = f.disponible && !ya.has(f.id);
    const casilla = el('input', {
      type: 'checkbox',
      name: 'fuente',
      value: f.id,
      disabled: !usable,
      checked: usable && seleccion.has(f.id),
    });
    const notas = [el('span', { className: 'etiqueta-formato', textContent: f.formato })];
    if (ya.has(f.id)) notas.push(el('span', { className: 'etiqueta-estado cargada', textContent: 'cargada' }));
    if (!f.disponible) notas.push(el('span', { className: 'etiqueta-estado', textContent: 'no disponible', title: f.motivo ?? '' }));
    contenedor.append(el('div', { className: 'fila-fuente' },
      el('label', { className: `opcion${usable ? '' : ' desactivada'}` }, casilla, f.nombre, ...notas)));
  }
  actualizarBotones();
}

/**
 * Sincroniza el estado habilitado/deshabilitado de los botones de acción y la casilla "Seleccionar todas".
 * @returns {void}
 */
function actualizarBotones() {
  const n = marcadas().length;
  $('cargar').disabled = n === 0 || estado.ocupado;
  $('borrar').disabled = estado.ocupado;
  const posibles = seleccionables().length;
  $('todas').disabled = posibles === 0;
  $('todas').checked = posibles > 0 && n === posibles;
}

/**
 * Consulta en paralelo el catálogo de fuentes y el estado del almacén, y redibuja la interfaz.
 * @returns {Promise<void>}
 */
async function refrescar() {
  [estado.fuentes, estado.almacen] = await Promise.all([api('GET', '/api/fuentes'), api('GET', '/api/almacen/estado')]);
  pintarAlmacen();
  pintarFuentes();
}

// ---------------------------------------------------------------- resultados

/**
 * Construye una tabla HTML a partir de una definición de columnas y un listado de filas.
 * Limita el renderizado en pantalla para no bloquear el navegador en informes muy grandes.
 *
 * @param {Array<[string, string]>} columnas - Pares `[claveCampo, tituloColumna]`.
 * @param {Array<Record<string, any>>} filas - Registros a representar en la tabla.
 * @param {number} [limite=2000] - Máximo de filas mostradas en el DOM.
 * @returns {HTMLTableElement} Elemento `<table>` construido.
 */
function tabla(columnas, filas, limite = 2000) {
  const cuerpo = filas.slice(0, limite).map(f => el('tr', {}, columnas.map(([clave]) => el('td', {
    textContent: clave === 'categoria' ? (TIPOS[f.categoria] ?? '') : (f[clave] ?? ''),
  }))));
  return el('table', {},
    el('thead', {}, el('tr', {}, columnas.map(([, titulo]) => el('th', { textContent: titulo })))),
    el('tbody', {}, cuerpo),
    filas.length > limite ? el('caption', { className: 'nota', textContent: `Se muestran ${limite} de ${filas.length}. El informe completo se puede descargar.` }) : null);
}

/**
 * Crea una sección desplegable (`<details>`) con una tabla de incidencias si existen filas.
 *
 * @param {string} titulo - Título base mostrado en el `<summary>`.
 * @param {Array<object> | undefined} filas - Lista de registros a mostrar.
 * @param {Array<[string, string]>} columnas - Definición de columnas `[clave, título]`.
 * @param {boolean} [abierto=false] - Indica si el desplegable aparece abierto inicialmente.
 * @returns {HTMLDetailsElement | null} Elemento `<details>` o `null` si no hay filas.
 */
function seccion(titulo, filas, columnas, abierto = false) {
  if (!filas?.length) return null;
  return el('details', { open: abierto }, el('summary', { textContent: `${titulo} (${filas.length})` }), tabla(columnas, filas));
}

/**
 * Crea la sección desplegable específica para los avisos de validación, incluyendo la columna
 * de fila únicamente cuando algún aviso dispone de número de fila.
 *
 * @param {Array<object> | undefined} avisos - Lista de avisos devueltos por el informe.
 * @returns {HTMLDetailsElement | null} Elemento `<details>` o `null` si no hay avisos.
 */
function seccionAvisos(avisos) {
  if (!avisos?.length) return null;
  const columnas = [['id', 'Id'], ['categoria', 'Tipo de aviso'], ['campo', 'Campo'], ['mensaje', 'Aviso']];
  if (avisos.some(aviso => aviso.fila != null && aviso.fila !== '')) columnas.unshift(['fila', 'Fila']);
  return el('details', {},
    el('summary', { textContent: `Avisos (${avisos.length})` }),
    el('div', { className: 'tabla-avisos' }, tabla(columnas, avisos)));
}

/**
 * Crea la sección desplegable con las entidades finalmente insertadas en la base de datos.
 * Se muestra abierta por defecto cuando el lote tiene 20 o menos entidades.
 *
 * @param {Array<object> | undefined} entidades - Lista de entidades cargadas en el almacén.
 * @returns {HTMLDetailsElement | null} Elemento `<details>` o `null` si no hay entidades.
 */
function seccionEntidadesSubidas(entidades) {
  if (!entidades?.length) return null;
  const filas = entidades.map(e => ({
    cod_entidad: e.cod_entidad ?? '',
    nombre: e.nombre ?? '',
    ambito: e.ambito ?? '',
    direccion: e.direccion ?? '',
    codigo_postal: e.codigo_postal ?? '',
    localidad: e.en_localidad?.nombre ?? '',
    provincia: e.en_localidad?.en_provincia?.nombre ?? '',
    contacto: e.contacto ?? '',
  }));
  return el('details', { open: filas.length <= 20 },
    el('summary', { textContent: `Resultados subidos a la base de datos (${filas.length})` }),
    el('div', { className: 'tabla-scroll' }, tabla([
      ['cod_entidad', 'Código'],
      ['nombre', 'Nombre'],
      ['ambito', 'Ámbito'],
      ['direccion', 'Dirección'],
      ['codigo_postal', 'CP'],
      ['localidad', 'Localidad'],
      ['provincia', 'Provincia'],
      ['contacto', 'Contacto'],
    ], filas)));
}

/**
 * Formateadores de texto descriptivo para cada tipo de lista de incidencias en el resumen interactivo.
 * @type {Record<string, (item: object) => string>}
 */
const DETALLE = {
  rechazados: i => i.motivo,
  duplicados: i => i.tipo === 'posible' ? `Se parece al id ${i.duplica_a}. ${i.accion}` : `${i.tipo}: repite la fila ${i.fila_original ?? '?'}. ${i.accion ?? ''}`,
  reparados: i => `"${i.antes ?? ''}" → "${i.despues ?? ''}". ${i.motivo ?? ''}`,
  avisos: i => i.mensaje,
};

/**
 * Nombres legibles para las listas de incidencias al mostrar el encabezado del detalle interactivo.
 * @type {Record<string, string>}
 */
const NOMBRE_LISTA = { rechazados: 'rechazados', duplicados: 'duplicados', reparados: 'reparados', avisos: 'avisos' };

/**
 * Extrae y normaliza los registros de un informe pertenecientes a una lista y categoría concretas.
 * En el caso de `duplicados`, combina tanto duplicados confirmados como posibles duplicados.
 *
 * @param {object} informe - Informe completo de carga de una fuente.
 * @param {'rechazados' | 'duplicados' | 'reparados' | 'avisos'} lista - Tipo de lista a consultar.
 * @param {string} categoria - Categoría de incidencia (clave de `TIPOS`).
 * @returns {Array<{ fila: string | number, id: string, entidad: string, campo: string, detalle: string }>} Filas normalizadas para la tabla de detalle.
 */
function registrosDe(informe, lista, categoria) {
  const origen = lista === 'duplicados' ? [...(informe.duplicados ?? []), ...(informe.posibles_duplicados ?? [])] : (informe[lista] ?? []);
  return origen.filter(i => i.categoria === categoria).map(i => ({
    fila: i.fila ?? '',
    id: i.id ?? '',
    entidad: i.nombre ?? '',
    campo: i.campo ?? '',
    detalle: DETALLE[lista](i),
  }));
}

/**
 * Construye una matriz interactiva de conteos por tipo de error y estado (rechazados, duplicados,
 * reparados y avisos). Al pulsar cualquier cifra distinta de cero, despliega debajo la tabla
 * filtrada con los registros correspondientes.
 *
 * @param {Record<string, Record<string, number>>} pc - Conteo agregado `por_categoria` del resumen.
 * @param {object} informe - Informe detallado de la fuente.
 * @returns {HTMLDetailsElement} Sección desplegable con la matriz interactiva.
 */
function resumenInteractivo(pc, informe) {
  const detalle = el('div', { className: 'detalle-tipo' });
  let activa = null;
  const columnas = [['fila', 'Fila'], ['id', 'Id'], ['entidad', 'Entidad'], ['campo', 'Campo'], ['detalle', 'Detalle']];
  const celda = (lista, categoria, n) => {
    if (!n) return el('td', { textContent: '0' });
    const b = el('button', { type: 'button', className: 'cuenta', textContent: String(n), title: 'Ver cuáles son' });
    // Alterna el despliegue de la tabla de detalle asociada a esta celda.
    b.addEventListener('click', () => {
      if (activa === b) { detalle.replaceChildren(); b.classList.remove('activa'); activa = null; return; }
      activa?.classList.remove('activa');
      activa = b;
      b.classList.add('activa');
      const filas = registrosDe(informe, lista, categoria);
      detalle.replaceChildren(
        el('p', { className: 'nota', textContent: `${TIPOS[categoria]} · ${NOMBRE_LISTA[lista]}` }),
        tabla(columnas.filter(([c]) => filas.some(f => f[c] !== '')), filas),
      );
    });
    return el('td', {}, b);
  };
  const cuerpo = Object.entries(TIPOS).map(([k, nombre]) => el('tr', {},
    el('td', { textContent: nombre }),
    ...['rechazados', 'duplicados', 'reparados', 'avisos'].map(l => celda(l, k, pc[k]?.[l] ?? 0))));
  return el('details', { open: true },
    el('summary', { textContent: 'Resumen por tipo de error (pulsa una cifra para ver cuáles son)' }),
    el('table', {},
      el('thead', {}, el('tr', {}, ['Tipo de error', 'Rechazados', 'Duplicados', 'Reparados', 'Avisos'].map(t => el('th', { textContent: t })))),
      el('tbody', {}, cuerpo)),
    detalle);
}

/**
 * Fuerza la descarga en el navegador de un archivo generado en memoria mediante un Blob.
 *
 * @param {string} nombre - Nombre sugerido para el archivo descargado.
 * @param {string} contenido - Contenido textual del archivo.
 * @param {string} [tipo='text/plain;charset=utf-8'] - Tipo MIME del Blob generado.
 * @returns {void}
 */
function descargarArchivo(nombre, contenido, tipo = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
  const a = el('a', { href: url, download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
  // Se retrasa la revocación de la URL temporal para garantizar que el navegador inicie la descarga.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Construye la tarjeta completa de resultados para una fuente tras una operación de carga,
 * incluyendo cifras resumen, botones de descarga de entregables, entidades subidas y desglose de incidencias.
 *
 * @param {object} r - Objeto de resultado individual devuelto por `POST /api/carga`.
 * @returns {HTMLElement} Elemento `<article>` con el resultado de la fuente.
 */
function tarjeta(r) {
  const nodo = el('article', { className: 'fuente' },
    el('h3', {}, r.nombre ?? r.fuente, el('span', { className: `estado ${r.estado}`, textContent: ETIQUETAS[r.estado] ?? r.estado })),
    el('p', { className: 'mensaje', textContent: r.mensaje ?? '' }));

  const s = r.resumen;
  if (s) {
    nodo.append(el('p', { className: 'cifras' },
      [['Leídas', s.leidos], ['Cargadas', s.cargados], ['Rechazadas', s.rechazados], ['Duplicadas', s.duplicados], ['Con reparaciones', s.con_reparaciones], ['Con avisos', s.con_avisos]]
        .map(([n, v]) => el('span', {}, `${n}: `, el('b', { textContent: String(v ?? 0) })))));

    // Botones de descarga para los artefactos generados (informe TXT, datos TXT e informe JSON).
    const descargas = el('div', { className: 'acciones-descarga' });
    if (r.entrega?.informeTxt) {
      descargas.append(el('button', {
        type: 'button',
        className: 'descargar',
        textContent: `Descargar Informe_${r.fuente}.txt`,
        onclick: () => descargarArchivo(`Informe_${r.fuente}.txt`, r.entrega.informeTxt),
      }));
    }
    if (r.entrega?.datosTxt) {
      descargas.append(el('button', {
        type: 'button',
        className: 'descargar',
        textContent: `Descargar Datos_${r.fuente}.txt`,
        onclick: () => descargarArchivo(`Datos_${r.fuente}.txt`, r.entrega.datosTxt),
      }));
    }
    if (r.informe) {
      descargas.append(el('button', {
        type: 'button',
        className: 'descargar',
        textContent: `Descargar informe_${r.fuente}.json`,
        onclick: () => descargarArchivo(`informe_${r.fuente}.json`, JSON.stringify(r.informe, null, 2), 'application/json'),
      }));
    }
    if (descargas.childElementCount > 0) nodo.append(descargas);

    if (r.entidades?.length) nodo.append(seccionEntidadesSubidas(r.entidades));
    if (s.por_categoria && r.informe) nodo.append(resumenInteractivo(s.por_categoria, r.informe));
    const i = r.informe;
    if (i) {
      nodo.append(...[
        seccion('Registros rechazados', i.rechazados, [['fila', 'Fila'], ['id', 'Id'], ['categoria', 'Tipo de error'], ['campo', 'Campo'], ['motivo', 'Motivo']]),
        seccion('Duplicados', i.duplicados, [['fila', 'Fila repetida'], ['fila_original', 'Primera aparición'], ['id', 'Id'], ['nombre', 'Entidad'], ['tipo', 'Tipo'], ['accion', 'Acción']]),
        seccion('Posibles duplicados (se conservan ambos)', i.posibles_duplicados, [['id', 'Id'], ['nombre', 'Entidad'], ['localidad', 'Localidad'], ['duplica_a', 'Se parece al Id'], ['accion', 'Qué dicen las demás columnas']]),
        seccion('Datos reparados', i.reparados, [['fila', 'Fila'], ['id', 'Id'], ['categoria', 'Tipo de error'], ['campo', 'Campo'], ['antes', 'Antes'], ['despues', 'Después'], ['motivo', 'Motivo']]),
        seccionAvisos(i.avisos),
      ].filter(Boolean));
    }
  }
  return nodo;
}

/**
 * Reemplaza el contenido del contenedor `#resultados` con los nodos proporcionados.
 * @param {...Node} nodos - Nodos DOM a mostrar.
 * @returns {void}
 */
function mostrar(...nodos) { $('resultados').replaceChildren(...nodos); }

/**
 * Muestra un único mensaje de estado textual en el área de resultados.
 * @param {string} texto - Texto del mensaje.
 * @param {string} [clase='vacio'] - Clase CSS aplicada al párrafo.
 * @returns {void}
 */
const mostrarMensaje = (texto, clase = 'vacio') => mostrar(el('p', { className: clase, textContent: texto }));

// ---------------------------------------------------------------- acciones

/**
 * Manejador del envío del formulario: lanza la carga de las fuentes marcadas contra
 * `POST /api/carga`, muestra las tarjetas de resultado y descarga automáticamente los informes si procede.
 *
 * @param {SubmitEvent} evento - Evento `submit` del formulario de carga.
 * @returns {Promise<void>}
 */
async function cargar(evento) {
  evento.preventDefault();
  const ids = marcadas();
  if (!ids.length) return;
  estado.ocupado = true;
  actualizarBotones();
  mostrarMensaje('Cargando a través de los wrappers y el extractor…');
  try {
    const fuentes = ids.map(fuente => ({ fuente }));
    const mostrarSelenium = $('selenium-visible').checked;
    const { resultados, estado: nuevo } = await api('POST', '/api/carga', { fuentes, mostrarSelenium });
    estado.almacen = nuevo;
    mostrar(...resultados.map(tarjeta));

    // Descarga automática de informes TXT para fuentes cargadas con éxito si la opción está marcada.
    if ($('descargar-auto').checked) {
      for (const r of resultados) {
        if (r.estado === 'cargada' && r.entrega?.informeTxt) {
          descargarArchivo(`Informe_${r.fuente}.txt`, r.entrega.informeTxt);
        }
      }
    }
  } catch (e) {
    mostrarMensaje(`No se pudo completar la carga: ${e.message}`, 'mensaje');
  } finally {
    estado.ocupado = false;
    await refrescar().catch(() => {});
  }
}

/**
 * Cancela la operación en curso en la interfaz, oculta el diálogo de confirmación
 * y restablece la vista de fuentes.
 * @returns {void}
 */
function cancelar() {
  $('confirmar').hidden = true;
  mostrar(el('p', { className: 'vacio', textContent: 'Operación cancelada.' }));
  pintarFuentes();
}

/**
 * Ejecuta el borrado completo del almacén mediante `DELETE /api/almacen` con cabecera de confirmación,
 * informando del número de registros eliminados y refrescando la vista.
 * @returns {Promise<void>}
 */
async function borrar() {
  $('confirmar').hidden = true;
  estado.ocupado = true;
  actualizarBotones();
  try {
    const { borrado } = await api('DELETE', '/api/almacen', undefined, { 'X-Confirmar': 'borrar' });
    mostrarMensaje(`Almacén borrado: ${borrado.entidades} entidades, ${borrado.localidades} localidades y ${borrado.provincias} provincias. Ya puede cargar de nuevo cualquier fuente.`, 'mensaje');
  } catch (e) {
    mostrarMensaje(`No se pudo borrar: ${e.message}`, 'mensaje');
  } finally {
    estado.ocupado = false;
    await refrescar().catch(() => {});
  }
}

// Registro de manejadores de eventos de la interfaz de carga.
$('formulario').addEventListener('submit', cargar);
$('formulario').addEventListener('change', evento => {
  // Al alternar la casilla "todas", sincroniza todas las fuentes actualmente seleccionables.
  if (evento.target.id === 'todas') {
    for (const f of seleccionables()) {
      const input = document.querySelector(`input[name="fuente"][value="${f.id}"]`);
      if (input) input.checked = evento.target.checked;
    }
  }
  if (evento.target.name === 'fuente' || evento.target.id === 'todas') actualizarBotones();
});
$('cancelar').addEventListener('click', cancelar);
// Muestra el diálogo de confirmación antes de vaciar el almacén y mueve el foco al botón seguro ("No").
$('borrar').addEventListener('click', () => { $('confirmar').hidden = false; $('confirmar-no').focus(); });
$('confirmar-no').addEventListener('click', () => { $('confirmar').hidden = true; $('borrar').focus(); });
$('confirmar-si').addEventListener('click', borrar);

// Inicialización de la pantalla: mensaje inicial y primera carga de fuentes y estado del almacén.
mostrar(el('p', { className: 'vacio', textContent: 'Aún no se ha cargado nada en esta sesión.' }));
refrescar().catch(e => mostrarMensaje(`No se pudo conectar con la API de Carga: ${e.message}`, 'mensaje'));
