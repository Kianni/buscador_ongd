// Interfaz de búsqueda y mapa interactivo (OpenLayers).
// Comunica EXCLUSIVAMENTE con la API de Búsqueda.
// Búsqueda por filtros (GET /api/busqueda) y Mapa sin filtros (GET /api/mapa) son funciones completamente independientes.
// Todo el texto procedente de la API se inserta con textContent (nunca innerHTML).

const $ = id => document.getElementById(id);
const el = (etiqueta, props = {}, ...hijos) => {
  const nodo = Object.assign(document.createElement(etiqueta), props);
  for (const h of hijos.flat()) if (h !== null && h !== undefined) nodo.append(h);
  return nodo;
};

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

function resolverBaseApiBusqueda() {
  const params = new URLSearchParams(window.location.search);
  const explicita = params.get('api');
  if (explicita) return explicita.replace(/\/+$/, '');
  if (window.location.port === '3001') return '';
  const host = window.location.hostname || '127.0.0.1';
  return `${window.location.protocol === 'https:' ? 'https' : 'http'}://${host}:3001`;
}

const API_BUSQUEDA = resolverBaseApiBusqueda();
$('enlace-openapi').href = `${API_BUSQUEDA || window.location.origin}/docs`;
if (window.location.port === '3001') {
  const host = window.location.hostname || '127.0.0.1';
  $('enlace-carga').href = `http://${host}:3000/carga`;
}

async function consultarApi(ruta) {
  const res = await fetch(`${API_BUSQUEDA}${ruta}`);
  const datos = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(datos.mensaje ?? `Error HTTP ${res.status}`);
  return datos;
}

function etiquetaAmbito(valor) {
  return ETIQUETAS_AMBITO[valor] ?? valor ?? '';
}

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

async function cargarCatalogoFiltros() {
  const datos = await consultarApi('/api/busqueda/filtros');

  const selectAmbito = $('f-ambito');
  selectAmbito.replaceChildren(el('option', { value: '', textContent: 'Todos los ámbitos' }));
  for (const a of datos.ambitos ?? []) {
    selectAmbito.append(el('option', { value: a, textContent: etiquetaAmbito(a) }));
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

async function ejecutarBusqueda(evento) {
  if (evento) evento.preventDefault();
  const mensaje = $('mensaje-busqueda');
  mensaje.className = 'mensaje-panel';
  mensaje.textContent = 'Buscando…';
  $('btn-buscar').disabled = true;

  try {
    const params = new URLSearchParams();
    const campos = [
      ['q', $('f-q').value.trim()],
      ['nombre', $('f-nombre').value.trim()],
      ['ambito', $('f-ambito').value.trim()],
      ['provincia', $('f-provincia').value.trim()],
      ['localidad', $('f-localidad').value.trim()],
      ['codigo_postal', $('f-cp').value.trim()],
      ['fuente', $('f-fuente').value.trim()],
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

$('form-busqueda').addEventListener('submit', ejecutarBusqueda);
$('btn-limpiar').addEventListener('click', () => {
  $('form-busqueda').reset();
  ejecutarBusqueda();
});

// ============================================================================
// 2. MAPA INTERACTIVO CON OPENLAYERS (INDEPENDIENTE DE LA BÚSQUEDA)
// ============================================================================

const estadoMapa = {
  mapa: null,
  fuenteVector: null,
  overlay: null,
  puntos: [],
};

function cerrarPopup() {
  $('popup-mapa').hidden = true;
  if (estadoMapa.overlay) estadoMapa.overlay.setPosition(undefined);
}

function mostrarPopup(coordenada, listaPuntos) {
  const contenedor = $('popup-contenido');
  contenedor.replaceChildren();

  for (const p of listaPuntos) {
    contenedor.append(el('div', { className: 'popup-item' },
      el('p', { className: 'popup-titulo', textContent: p.nombre ?? '' }),
      p.ambito ? el('p', { className: 'popup-dato' }, el('strong', { textContent: 'Ámbito: ' }), etiquetaAmbito(p.ambito)) : null,
      p.direccion ? el('p', { className: 'popup-dato' }, el('strong', { textContent: 'Dirección: ' }), p.direccion) : null,
      el('p', { className: 'popup-dato' },
        el('strong', { textContent: 'Ubicación: ' }),
        [p.localidad, p.provincia].filter(Boolean).join(', ')),
    ));
  }

  $('popup-mapa').hidden = false;
  estadoMapa.overlay.setPosition(coordenada);
}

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

  estadoMapa.mapa.on('pointermove', evento => {
    const sobrePunto = estadoMapa.mapa.hasFeatureAtPixel(evento.pixel, { hitTolerance: 6 });
    estadoMapa.mapa.getTargetElement().style.cursor = sobrePunto ? 'pointer' : '';
  });

  $('popup-cerrar').addEventListener('click', cerrarPopup);
  return true;
}

function encuadrarTodosLosPuntos() {
  if (!estadoMapa.mapa || !estadoMapa.fuenteVector) return;
  const features = estadoMapa.fuenteVector.getFeatures();
  if (features.length === 0) return;
  const extension = estadoMapa.fuenteVector.getExtent();
  estadoMapa.mapa.getView().fit(extension, { padding: [48, 48, 48, 48], maxZoom: 13, duration: 300 });
}

function centrarEn(lon, lat, zoom) {
  if (!estadoMapa.mapa || typeof window.ol === 'undefined') return;
  estadoMapa.mapa.getView().animate({ center: window.ol.proj.fromLonLat([lon, lat]), zoom, duration: 300 });
}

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

$('btn-recargar-mapa').addEventListener('click', cargarMapa);
$('btn-mapa-todo').addEventListener('click', encuadrarTodosLosPuntos);
$('btn-mapa-peninsula').addEventListener('click', () => centrarEn(-0.37, 40.2, 7));
$('btn-mapa-canarias').addEventListener('click', () => centrarEn(-15.6, 28.2, 8));

// ============================================================================
// ARRANQUE INICIAL
// ============================================================================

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
