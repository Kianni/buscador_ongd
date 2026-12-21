/**
 * @fileoverview Lógica de cliente para la interfaz de búsqueda y mapa interactivo (OpenLayers).
 * Comunica EXCLUSIVAMENTE con la API de Búsqueda.
 *
 * Arquitectura:
 * - Búsqueda por filtros (`GET /api/busqueda`) y Mapa sin filtros (`GET /api/mapa`) son
 *   funcionalidades completamente independientes.
 * - Seguridad XSS: todo el texto procedente de la API se inserta mediante `textContent`
 *   (nunca `innerHTML`).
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
 * @param {Record<string, any>} [props={}] - Propiedades a asignar sobre el nodo creado.
 * @param {...(Node | string | null | undefined | Array<Node | string | null | undefined>)} hijos - Nodos o textos hijos; los valores nulos o indefinidos se ignoran.
 * @returns {HTMLElement} Elemento DOM construido.
 */
const el = (etiqueta, props = {}, ...hijos) => {
  const nodo = Object.assign(document.createElement(etiqueta), props);
  for (const h of hijos.flat()) if (h !== null && h !== undefined) nodo.append(h);
  return nodo;
};

/**
 * Diccionario de códigos de ámbito normalizados a su etiqueta legible en español.
 * @type {Record<string, string>}
 */
const ETIQUETAS_AMBITO = {
  MAYORES: 'Mayores',
  DISCAPACIDAD: 'Discapacidad',
  SALUD_MENTAL: 'Salud mental',
  INFANCIA_Y_JUVENTUD: 'Infancia y juventud',
  MUJER: 'Mujer',
  MIGRACION: 'Migración',
  INCLUSION_SOCIAL: 'Inclusión social',
  EDUCACION_Y_FORMACION: 'Educación y formación',
  EMPLEO_E_INSERCION_LABORAL: 'Empleo e inserción laboral',
  SALUD_Y_ATENCION_SOCIOSANITARIA: 'Salud y atención sociosanitaria',
  VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA: 'Voluntariado y participación comunitaria',
  CULTURA_Y_DESARROLLO_COMUNITARIO: 'Cultura y desarrollo comunitario',
};

/**
 * Determina la URL base de la API de Búsqueda siguiendo este orden de prioridad:
 * 1. Parámetro de consulta `?api=...` en la URL actual.
 * 2. Configuración inyectada en `window.__ONGD_CONFIG__?.apiBusquedaUrl` (desde `/config.js`).
 * 3. Ruta relativa vacía si la página se sirve directamente desde el puerto `3001`.
 * 4. Mismo protocolo y host actual apuntando al puerto `3001`.
 *
 * @returns {string} URL base sin barra diagonal final (o cadena vacía si es el mismo origen).
 */
function resolverBaseApiBusqueda() {
  const params = new URLSearchParams(window.location.search);
  const explicita = params.get('api');
  if (explicita) return explicita.replace(/\/+$/, '');
  const configurada = window.__ONGD_CONFIG__?.apiBusquedaUrl;
  if (configurada) return String(configurada).replace(/\/+$/, '');
  if (window.location.port === '3001') return '';
  const host = window.location.hostname || '127.0.0.1';
  return `${window.location.protocol === 'https:' ? 'https' : 'http'}://${host}:3001`;
}

/**
 * URL base resuelta de la API de Búsqueda.
 * @type {string}
 */
const API_BUSQUEDA = resolverBaseApiBusqueda();
$('enlace-openapi').href = `${API_BUSQUEDA || window.location.origin}/docs`;

/**
 * Realiza una petición GET a la API de Búsqueda y devuelve el JSON parseado.
 *
 * @param {string} ruta - Ruta relativa del endpoint (incluyendo query string si procede).
 * @returns {Promise<any>} Datos JSON devueltos por la API.
 * @throws {Error} Si la respuesta HTTP indica error (`!res.ok`).
 */
async function consultarApi(ruta) {
  const res = await fetch(`${API_BUSQUEDA}${ruta}`);
  const datos = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(datos.mensaje ?? `Error HTTP ${res.status}`);
  return datos;
}

/**
 * Convierte un código de ámbito en su etiqueta legible; si no existe en el diccionario,
 * devuelve el propio valor recibido.
 *
 * @param {string | null | undefined} valor - Código de ámbito.
 * @returns {string} Etiqueta legible para mostrar en la interfaz.
 */
function etiquetaAmbito(valor) {
  return ETIQUETAS_AMBITO[valor] ?? valor ?? '';
}

/**
 * Valida y construye un elemento `<a>` seguro para una URL externa, permitiendo únicamente
 * protocolos `http:` y `https:` y añadiendo `rel="noopener noreferrer"`.
 *
 * @param {string | null | undefined} url - URL recibida de los datos de la entidad.
 * @returns {HTMLAnchorElement | null} Enlace seguro o `null` si la URL no es válida o usa un esquema inseguro.
 */
function enlaceSeguro(url) {
  if (!url || typeof url !== 'string') return null;
  const limpia = url.trim();
  const conEsquema = /^https?:\/\//i.test(limpia) ? limpia : /^www\./i.test(limpia) ? `https://${limpia}` : null;
  if (!conEsquema) return null;
  try {
    const parsed = new URL(conEsquema);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return el('a', { href: parsed.href, target: '_blank', rel: 'noopener noreferrer', textContent: limpia });
  } catch {
    return null;
  }
}

// ============================================================================
// 1. BÚSQUEDA POR FILTROS (INDEPENDIENTE DEL MAPA)
// ============================================================================

/**
 * Obtiene desde `/api/busqueda/filtros` los catálogos de ámbitos, provincias y localidades
 * disponibles en el almacén y puebla los controles de filtro del formulario.
 * @returns {Promise<void>}
 */
async function cargarCatalogoFiltros() {
  const datos = await consultarApi('/api/busqueda/filtros');

  const selectTipo = $('f-tipo');
  selectTipo.replaceChildren(el('option', { value: '', textContent: 'Todos los tipos' }));
  for (const a of datos.ambitos ?? []) {
    selectTipo.append(el('option', { value: a, textContent: etiquetaAmbito(a) }));
  }

  const selectProvincia = $('f-provincia');
  selectProvincia.replaceChildren(el('option', { value: '', textContent: 'Todas las provincias' }));
  for (const p of datos.provincias ?? []) {
    selectProvincia.append(el('option', { value: p.codigo, textContent: `${p.nombre} (${p.codigo})` }));
  }

  const datalist = $('lista-localidades');
  datalist.replaceChildren();
  for (const l of datos.localidades ?? []) {
    datalist.append(el('option', { value: l.nombre, label: `${l.nombre} (${l.codigo})` }));
  }
}

/**
 * Renderiza en la tabla `#cuerpo-resultados` las entidades devueltas por la API de Búsqueda
 * y actualiza el contador de resultados.
 *
 * @param {{ total?: number, resultados?: Array<object> }} respuesta - Respuesta de `GET /api/busqueda`.
 * @returns {void}
 */
function pintarResultadosBusqueda(respuesta) {
  const cuerpo = $('cuerpo-resultados');
  const resultados = respuesta.resultados ?? [];
  $('contador-busqueda').textContent = `${respuesta.total ?? resultados.length} resultados`;
  cuerpo.replaceChildren();

  if (resultados.length === 0) {
    cuerpo.append(el('tr', {}, el('td', {
      colSpan: 8,
      textContent: 'No se encontraron entidades con los filtros seleccionados.',
    })));
    return;
  }

  for (const r of resultados) {
    // Celda de contacto: combina teléfono/email con enlace web validado o texto plano.
    const celdaContacto = el('div', { className: 'celda-contacto' });
    if (r.contacto) celdaContacto.append(el('span', { textContent: r.contacto }));
    const link = enlaceSeguro(r.url);
    if (link) celdaContacto.append(link);
    else if (r.url) celdaContacto.append(el('span', { textContent: r.url }));
    if (celdaContacto.childElementCount === 0) celdaContacto.append(el('span', { className: 'sin-dato', textContent: '—' }));

    cuerpo.append(el('tr', {},
      el('td', { className: 'celda-nombre' },
        r.nombre ?? '',
        r.descripcion ? el('span', { className: 'celda-desc', textContent: r.descripcion }) : null),
      el('td', {}, r.ambito ? el('span', { className: 'etiqueta-ambito', textContent: etiquetaAmbito(r.ambito) }) : ''),
      el('td', { textContent: r.direccion ?? '' }),
      el('td', { textContent: r.codigo_postal ?? '' }),
      el('td', { textContent: r.localidad?.nombre ?? '' }),
      el('td', { textContent: r.provincia?.nombre ?? '' }),
      el('td', {}, celdaContacto),
      el('td', {}, r.fuente ? el('span', { className: 'etiqueta-fuente', textContent: r.fuente }) : ''),
    ));
  }
}

/**
 * Recoge los filtros activos del formulario, consulta `GET /api/busqueda` y actualiza la tabla
 * y el mensaje informativo de estado.
 *
 * @param {SubmitEvent} [evento] - Evento `submit` opcional cuando se invoca desde el formulario.
 * @returns {Promise<void>}
 */
async function ejecutarBusqueda(evento) {
  if (evento) evento.preventDefault();
  const mensaje = $('mensaje-busqueda');
  mensaje.className = 'mensaje-panel';
  mensaje.textContent = 'Buscando…';
  $('btn-buscar').disabled = true;

  try {
    const params = new URLSearchParams();
    const campos = [
      ['tipo', $('f-tipo').value.trim()],
      ['provincia', $('f-provincia').value.trim()],
      ['localidad', $('f-localidad').value.trim()],
      ['codigo_postal', $('f-cp').value.trim()],
    ];
    for (const [k, v] of campos) if (v) params.set(k, v);

    const qs = params.toString();
    const respuesta = await consultarApi(qs ? `/api/busqueda?${qs}` : '/api/busqueda');
    pintarResultadosBusqueda(respuesta);
    mensaje.textContent = qs ? `Filtros aplicados: ${Object.keys(respuesta.filtros_aplicados ?? {}).join(', ')}.` : 'Mostrando todas las entidades sin filtros.';
  } catch (e) {
    mensaje.className = 'mensaje-panel error';
    mensaje.textContent = `No se pudo realizar la búsqueda: ${e.message}`;
  } finally {
    $('btn-buscar').disabled = false;
  }
}

// Manejadores del formulario de búsqueda por filtros.
$('form-busqueda').addEventListener('submit', ejecutarBusqueda);
$('btn-limpiar').addEventListener('click', () => {
  $('form-busqueda').reset();
  ejecutarBusqueda();
});

// ============================================================================
// 2. MAPA INTERACTIVO CON OPENLAYERS (INDEPENDIENTE DE LA BÚSQUEDA)
// ============================================================================

/**
 * Estado compartido de la instancia de OpenLayers y los puntos geolocalizados cargados.
 * @type {{ mapa: any, fuenteVector: any, overlay: any, puntos: Array<object> }}
 */
const estadoMapa = {
  mapa: null,
  fuenteVector: null,
  overlay: null,
  puntos: [],
};

/**
 * Oculta el popup del mapa y limpia la posición de su overlay.
 * @returns {void}
 */
function cerrarPopup() {
  $('popup-mapa').hidden = true;
  if (estadoMapa.overlay) estadoMapa.overlay.setPosition(undefined);
}

/**
 * Rellena y muestra el popup del mapa en la coordenada indicada con la información
 * de una o varias entidades ubicadas en el mismo punto.
 *
 * @param {Array<number>} coordenada - Coordenada en proyección del mapa (EPSG:3857).
 * @param {Array<object>} listaPuntos - Entidades encontradas bajo el clic del usuario.
 * @returns {void}
 */
function mostrarPopup(coordenada, listaPuntos) {
  const contenedor = $('popup-contenido');
  contenedor.replaceChildren();

  for (const p of listaPuntos) {
    contenedor.append(el('div', { className: 'popup-item' },
      el('p', { className: 'popup-titulo', textContent: p.nombre ?? '' }),
      p.ambito ? el('p', { className: 'popup-dato' }, el('strong', { textContent: 'Tipo: ' }), etiquetaAmbito(p.ambito)) : null,
      p.direccion ? el('p', { className: 'popup-dato' }, el('strong', { textContent: 'Dirección: ' }), p.direccion) : null,
      el('p', { className: 'popup-dato' },
        el('strong', { textContent: 'Ubicación: ' }),
        [p.localidad, p.provincia].filter(Boolean).join(', ')),
    ));
  }

  $('popup-mapa').hidden = false;
  estadoMapa.overlay.setPosition(coordenada);
}

/**
 * Inicializa de forma perezosa (una sola vez) el mapa de OpenLayers, su capa vectorial de puntos,
 * el overlay del popup y los eventos de interacción con el ratón.
 *
 * @returns {boolean} `true` si OpenLayers está disponible y el mapa quedó inicializado; `false` en caso contrario.
 */
function inicializarOpenLayers() {
  if (estadoMapa.mapa) return true;
  if (typeof window.ol === 'undefined') {
    const mensaje = $('mensaje-mapa');
    mensaje.className = 'mensaje-panel error';
    mensaje.textContent = 'No se pudo cargar la librería OpenLayers desde CDN (compruebe la conexión a Internet).';
    return false;
  }

  const ol = window.ol;
  estadoMapa.fuenteVector = new ol.source.Vector();

  // Capa vectorial con estilo circular azul y borde blanco para los marcadores de entidades.
  const capaPuntos = new ol.layer.Vector({
    source: estadoMapa.fuenteVector,
    style: new ol.style.Style({
      image: new ol.style.Circle({
        radius: 7,
        fill: new ol.style.Fill({ color: '#2b4c9b' }),
        stroke: new ol.style.Stroke({ color: '#ffffff', width: 2 }),
      }),
    }),
  });

  // Overlay flotante vinculado al elemento HTML del popup.
  estadoMapa.overlay = new ol.Overlay({
    element: $('popup-mapa'),
    autoPan: { animation: { duration: 200 } },
    positioning: 'bottom-center',
    offset: [0, -12],
  });

  estadoMapa.mapa = new ol.Map({
    target: 'mapa',
    layers: [
      new ol.layer.Tile({ source: new ol.source.OSM() }),
      capaPuntos,
    ],
    overlays: [estadoMapa.overlay],
    view: new ol.View({
      center: ol.proj.fromLonLat([-3.7, 40.2]),
      zoom: 6,
    }),
  });

  // Al hacer clic en el mapa, recopila todas las entidades en ese píxel y abre o cierra el popup.
  estadoMapa.mapa.on('singleclick', evento => {
    const encontrados = [];
    estadoMapa.mapa.forEachFeatureAtPixel(evento.pixel, feature => {
      const datos = feature.get('entidad');
      if (datos) encontrados.push(datos);
    }, { hitTolerance: 6 });

    if (encontrados.length > 0) {
      mostrarPopup(evento.coordinate, encontrados);
    } else {
      cerrarPopup();
    }
  });

  // Cambia el cursor a puntero cuando el ratón pasa sobre un marcador.
  estadoMapa.mapa.on('pointermove', evento => {
    const sobrePunto = estadoMapa.mapa.hasFeatureAtPixel(evento.pixel, { hitTolerance: 6 });
    estadoMapa.mapa.getTargetElement().style.cursor = sobrePunto ? 'pointer' : '';
  });

  $('popup-cerrar').addEventListener('click', cerrarPopup);
  return true;
}

/**
 * Ajusta la vista del mapa para encuadrar la extensión geográfica de todos los puntos cargados.
 * @returns {void}
 */
function encuadrarTodosLosPuntos() {
  if (!estadoMapa.mapa || !estadoMapa.fuenteVector) return;
  const features = estadoMapa.fuenteVector.getFeatures();
  if (features.length === 0) return;
  const extension = estadoMapa.fuenteVector.getExtent();
  estadoMapa.mapa.getView().fit(extension, { padding: [48, 48, 48, 48], maxZoom: 13, duration: 300 });
}

/**
 * Anima la cámara del mapa hacia una coordenada geográfica (longitud/latitud) y nivel de zoom concretos.
 *
 * @param {number} lon - Longitud en grados decimales (WGS84).
 * @param {number} lat - Latitud en grados decimales (WGS84).
 * @param {number} zoom - Nivel de zoom objetivo.
 * @returns {void}
 */
function centrarEn(lon, lat, zoom) {
  if (!estadoMapa.mapa || typeof window.ol === 'undefined') return;
  estadoMapa.mapa.getView().animate({ center: window.ol.proj.fromLonLat([lon, lat]), zoom, duration: 300 });
}

/**
 * Consulta `GET /api/mapa` para obtener todas las entidades geolocalizadas y las dibuja
 * como marcadores vectoriales en OpenLayers.
 * @returns {Promise<void>}
 */
async function cargarMapa() {
  const mensaje = $('mensaje-mapa');
  mensaje.className = 'mensaje-panel';
  mensaje.textContent = 'Cargando todos los puntos desde GET /api/mapa…';
  $('btn-recargar-mapa').disabled = true;
  cerrarPopup();

  try {
    const respuesta = await consultarApi('/api/mapa');
    const puntos = respuesta.puntos ?? [];
    estadoMapa.puntos = puntos;
    $('contador-mapa').textContent = `${respuesta.total ?? puntos.length} puntos`;

    if (inicializarOpenLayers()) {
      const ol = window.ol;
      estadoMapa.fuenteVector.clear();
      // Convierte cada entidad con coordenadas numéricas válidas en una Feature de OpenLayers.
      const features = puntos
        .filter(p => typeof p.longitud === 'number' && typeof p.latitud === 'number')
        .map(p => {
          const feature = new ol.Feature({
            geometry: new ol.geom.Point(ol.proj.fromLonLat([p.longitud, p.latitud])),
          });
          feature.set('entidad', p);
          return feature;
        });
      estadoMapa.fuenteVector.addFeatures(features);
      if (features.length > 0) encuadrarTodosLosPuntos();
      mensaje.textContent = features.length > 0
        ? `Mostrando ${features.length} entidades geolocalizadas. Haz clic en cualquier punto para ver su etiqueta.`
        : 'No hay entidades geolocalizadas cargadas en la base de datos.';
    }
  } catch (e) {
    mensaje.className = 'mensaje-panel error';
    mensaje.textContent = `No se pudo cargar el mapa: ${e.message}`;
  } finally {
    $('btn-recargar-mapa').disabled = false;
  }
}

// Manejadores de los controles de navegación y recarga del mapa.
$('btn-recargar-mapa').addEventListener('click', cargarMapa);
$('btn-mapa-todo').addEventListener('click', encuadrarTodosLosPuntos);
$('btn-mapa-peninsula').addEventListener('click', () => centrarEn(-0.37, 40.2, 7));
$('btn-mapa-canarias').addEventListener('click', () => centrarEn(-15.6, 28.2, 8));

// ============================================================================
// ARRANQUE INICIAL
// ============================================================================

/**
 * Punto de entrada de la interfaz de búsqueda y mapa:
 * 1. Verifica la conectividad con `/health` de la API de Búsqueda.
 * 2. Lanza en paralelo la carga de filtros + búsqueda inicial y la carga del mapa.
 * @returns {Promise<void>}
 */
async function iniciar() {
  const estadoApi = $('estado-api');
  try {
    const salud = await consultarApi('/health');
    estadoApi.className = 'estado-api ok';
    estadoApi.textContent = `API de Búsqueda conectada (${salud.almacen ?? 'ok'}) · ${API_BUSQUEDA || window.location.origin}`;
  } catch (e) {
    estadoApi.className = 'estado-api error';
    estadoApi.textContent = `No se pudo conectar con la API de Búsqueda (${API_BUSQUEDA || window.location.origin}): ${e.message}`;
    return;
  }

  // Las dos funciones se cargan en paralelo y de forma totalmente independiente.
  await Promise.all([
    cargarCatalogoFiltros().then(() => ejecutarBusqueda()),
    cargarMapa(),
  ]);
}

iniciar();
