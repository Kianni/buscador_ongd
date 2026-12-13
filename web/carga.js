// Formulario de carga. Todo el texto que viene de los datos se inserta con textContent (nunca innerHTML).
const $ = id => document.getElementById(id);
const el = (etiqueta, props = {}, ...hijos) => {
  const nodo = Object.assign(document.createElement(etiqueta), props);
  for (const h of hijos.flat()) if (h !== null && h !== undefined) nodo.append(h);
  return nodo;
};

const MAX_BYTES = 10 * 1024 * 1024;
const estado = { fuentes: [], almacen: null, ocupado: false, archivos: new Map() };
const TIPOS = { formato: 'Formato', faltante: 'Faltante', rango: 'Fuera de rango', duplicado: 'Duplicado', semantico: 'Semántico' };
const ETIQUETAS = {
  cargada: 'Cargada',
  ya_cargada: 'Ya cargada',
  no_disponible: 'No disponible',
  error_datos: 'Error en los datos',
  error_wrapper: 'Error de wrapper',
  error_almacen: 'Error del almacén',
  desconocida: 'Desconocida',
};

async function api(metodo, ruta, cuerpo, cabeceras = {}) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...cabeceras },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.mensaje ?? `Error ${r.status}`);
  return datos;
}

const cargadas = () => new Set((estado.almacen?.fuentes ?? []).map(f => f.fuente));
const seleccionables = () => estado.fuentes.filter(f => f.disponible && !cargadas().has(f.id));
const marcadas = () => [...document.querySelectorAll('input[name="fuente"]:checked')].map(i => i.value);

function pintarAlmacen() {
  const t = estado.almacen?.totales;
  const nodo = $('almacen');
  const tipo = estado.almacen?.almacen;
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

function filaArchivo(f) {
  const nombre = el('span', { className: 'nombre-archivo' });
  const accept = f.formato === 'XML' ? '.xml' : f.formato === 'CSV' ? '.csv' : '.json';
  const entrada = el('input', { type: 'file', hidden: true, accept });
  const botonQuitar = el('button', { type: 'button', className: 'quitar-archivo', textContent: 'Usar por defecto', hidden: true });

  const pintar = () => {
    const archivo = estado.archivos.get(f.id);
    if (archivo) {
      nombre.textContent = archivo.name;
      botonQuitar.hidden = false;
    } else {
      nombre.textContent = f.hayArchivoPorDefecto ? `por defecto (${f.archivoPorDefecto})` : 'sin archivo';
      botonQuitar.hidden = true;
    }
  };

  entrada.addEventListener('change', () => {
    const archivo = entrada.files[0];
    if (archivo) {
      estado.archivos.set(f.id, archivo);
      const casilla = document.querySelector(`input[name="fuente"][value="${f.id}"]`);
      if (casilla && !casilla.disabled) casilla.checked = true;
    }
    pintar();
    actualizarBotones();
  });

  botonQuitar.addEventListener('click', () => {
    estado.archivos.delete(f.id);
    entrada.value = '';
    pintar();
    actualizarBotones();
  });

  pintar();
  return el('div', { className: 'archivo' },
    el('label', { className: 'elegir' }, 'Elegir archivo…', entrada),
    nombre,
    botonQuitar);
}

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
      el('label', { className: `opcion${usable ? '' : ' desactivada'}` }, casilla, f.nombre, ...notas),
      usable ? filaArchivo(f) : null));
  }
  actualizarBotones();
}

function actualizarBotones() {
  const n = marcadas().length;
  $('cargar').disabled = n === 0 || estado.ocupado;
  $('borrar').disabled = estado.ocupado;
  const posibles = seleccionables().length;
  $('todas').disabled = posibles === 0;
  $('todas').checked = posibles > 0 && n === posibles;
}

async function refrescar() {
  [estado.fuentes, estado.almacen] = await Promise.all([api('GET', '/api/fuentes'), api('GET', '/api/almacen/estado')]);
  pintarAlmacen();
  pintarFuentes();
}

// ---------------------------------------------------------------- resultados

function tabla(columnas, filas, limite = 2000) {
  const cuerpo = filas.slice(0, limite).map(f => el('tr', {}, columnas.map(([clave]) => el('td', {
    textContent: clave === 'categoria' ? (TIPOS[f.categoria] ?? '') : (f[clave] ?? ''),
  }))));
  return el('table', {},
    el('thead', {}, el('tr', {}, columnas.map(([, titulo]) => el('th', { textContent: titulo })))),
    el('tbody', {}, cuerpo),
    filas.length > limite ? el('caption', { className: 'nota', textContent: `Se muestran ${limite} de ${filas.length}. El informe completo se puede descargar.` }) : null);
}

function seccion(titulo, filas, columnas, abierto = false) {
  if (!filas?.length) return null;
  return el('details', { open: abierto }, el('summary', { textContent: `${titulo} (${filas.length})` }), tabla(columnas, filas));
}

function seccionAvisos(avisos) {
  if (!avisos?.length) return null;
  const columnas = [['id', 'Id'], ['categoria', 'Tipo de aviso'], ['campo', 'Campo'], ['mensaje', 'Aviso']];
  if (avisos.some(aviso => aviso.fila != null && aviso.fila !== '')) columnas.unshift(['fila', 'Fila']);
  return el('details', {},
    el('summary', { textContent: `Avisos (${avisos.length})` }),
    el('div', { className: 'tabla-avisos' }, tabla(columnas, avisos)));
}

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

const DETALLE = {
  rechazados: i => i.motivo,
  duplicados: i => i.tipo === 'posible' ? `Se parece al id ${i.duplica_a}. ${i.accion}` : `${i.tipo}: repite la fila ${i.fila_original ?? '?'}. ${i.accion ?? ''}`,
  reparados: i => `"${i.antes ?? ''}" → "${i.despues ?? ''}". ${i.motivo ?? ''}`,
  avisos: i => i.mensaje,
};
const NOMBRE_LISTA = { rechazados: 'rechazados', duplicados: 'duplicados', reparados: 'reparados', avisos: 'avisos' };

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

function resumenInteractivo(pc, informe) {
  const detalle = el('div', { className: 'detalle-tipo' });
  let activa = null;
  const columnas = [['fila', 'Fila'], ['id', 'Id'], ['entidad', 'Entidad'], ['campo', 'Campo'], ['detalle', 'Detalle']];
  const celda = (lista, categoria, n) => {
    if (!n) return el('td', { textContent: '0' });
    const b = el('button', { type: 'button', className: 'cuenta', textContent: String(n), title: 'Ver cuáles son' });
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

function descargarArchivo(nombre, contenido, tipo = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([contenido], { type }));
  const a = el('a', { href: url, download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function tarjeta(r) {
  const nodo = el('article', { className: 'fuente' },
    el('h3', {}, r.nombre ?? r.fuente, el('span', { className: `estado ${r.estado}`, textContent: ETIQUETAS[r.estado] ?? r.estado })),
    el('p', { className: 'mensaje', textContent: r.mensaje ?? '' }));

  const s = r.resumen;
  if (s) {
    nodo.append(el('p', { className: 'cifras' },
      [['Leídas', s.leidos], ['Cargadas', s.cargados], ['Rechazadas', s.rechazados], ['Duplicadas', s.duplicados], ['Con reparaciones', s.con_reparaciones], ['Con avisos', s.con_avisos]]
        .map(([n, v]) => el('span', {}, `${n}: `, el('b', { textContent: String(v ?? 0) })))));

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

function mostrar(...nodos) { $('resultados').replaceChildren(...nodos); }
const mostrarMensaje = (texto, clase = 'vacio') => mostrar(el('p', { className: clase, textContent: texto }));

// ---------------------------------------------------------------- acciones

async function cargar(evento) {
  evento.preventDefault();
  const ids = marcadas();
  if (!ids.length) return;
  estado.ocupado = true;
  actualizarBotones();
  mostrarMensaje('Cargando a través de los wrappers y el extractor…');
  try {
    const fuentes = [];
    for (const id of ids) {
      const archivo = estado.archivos.get(id);
      if (archivo && archivo.size > MAX_BYTES) throw new Error(`"${archivo.name}" supera los 10 MB.`);
      fuentes.push({ fuente: id, ...(archivo ? { contenido: await archivo.text() } : {}) });
    }
    const mostrarSelenium = $('selenium-visible').checked;
    const { resultados, estado: nuevo } = await api('POST', '/api/carga', { fuentes, mostrarSelenium });
    estado.almacen = nuevo;
    estado.archivos.clear();
    mostrar(...resultados.map(tarjeta));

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

function cancelar() {
  estado.archivos.clear();
  $('confirmar').hidden = true;
  mostrar(el('p', { className: 'vacio', textContent: 'Operación cancelada.' }));
  pintarFuentes();
}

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

$('formulario').addEventListener('submit', cargar);
$('formulario').addEventListener('change', evento => {
  if (evento.target.id === 'todas') {
    for (const f of seleccionables()) {
      const input = document.querySelector(`input[name="fuente"][value="${f.id}"]`);
      if (input) input.checked = evento.target.checked;
    }
  }
  if (evento.target.name === 'fuente' || evento.target.id === 'todas') actualizarBotones();
});
$('cancelar').addEventListener('click', cancelar);
$('borrar').addEventListener('click', () => { $('confirmar').hidden = false; $('confirmar-no').focus(); });
$('confirmar-no').addEventListener('click', () => { $('confirmar').hidden = true; $('borrar').focus(); });
$('confirmar-si').addEventListener('click', borrar);

mostrar(el('p', { className: 'vacio', textContent: 'Aún no se ha cargado nada en esta sesión.' }));
refrescar().catch(e => mostrarMensaje(`No se pudo conectar con la API de Carga: ${e.message}`, 'mensaje'));
