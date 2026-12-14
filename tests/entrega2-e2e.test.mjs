import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { crearServidor as crearWrapperCAN } from '../wrappers/canarias/server.mjs';
import { crearServidor as crearWrapperCAT } from '../wrappers/catalunya/server.mjs';
import { crearServidor as crearWrapperCV } from '../wrappers/valenciana/server.mjs';
import { crearServidor as crearApiCarga } from '../api/server.mjs';
import { crearServidor as crearApiBusqueda } from '../api-busqueda/server.mjs';
import { crearServidorFrontend } from '../web/server.mjs';
import { AlmacenArchivo } from '../lib/almacen-archivo.mjs';
import { RepositorioArchivo } from '../api-busqueda/repositorio.mjs';

const RAIZ = fileURLToPath(new URL('../', import.meta.url));

function escuchar(servidor) {
  return new Promise((resolve, reject) => {
    servidor.once('error', reject);
    servidor.listen(0, '127.0.0.1', () => {
      const { port } = servidor.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function cerrar(servidor) {
  return new Promise(resolve => servidor.close(() => resolve()));
}

function puertoLibre() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

// Fixtures crudos en formato nativo de cada comunidad con coordenadas/CP para pruebas deterministas sin Selenium
const FIXTURE_CAN_JSON = JSON.stringify([
  {
    nif: 'R3500084C',
    denominacion: 'Ciudad De San Juan De Dios',
    numero_registro: 'ERE1987CA00001',
    direccion_tipo_via: 'Ctra',
    direccion_nombre_via: 'Carretera Ciudad San Juan De Dios',
    direccion_numero: '1',
    direccion_complemento: '_U',
    direccion_provincia_id: '35',
    direccion_provincia_nombre: 'Las Palmas',
    direccion_municipio_id: '35016',
    direccion_municipio_nombre: 'Palmas de Gran Canaria (Las)',
    direccion_isla_id: 'GC',
    direccion_isla_nombre: 'Gran Canaria',
    codigo_postal: '35015',
    latitud: 28.0819,
    longitud: -15.4321,
    telefono_1: '(34)928339080',
    telefono_2: '_U',
    pagina_web: 'www.sjdlaspalmas.es',
    area_id: '03',
    area_nombre: 'Discapacidad',
    subarea_id: '_U',
    subarea_nombre: '_U',
  },
]);

const FIXTURE_CAT_XML = `<?xml version='1.0' encoding='utf-8'?>
<registre_ongd>
  <entitat>
    <n_mero_registre>55</n_mero_registre>
    <nom_de_l_entitat>AssociacióEntrepobles</nom_de_l_entitat>
    <naturalesa>Associació</naturalesa>
    <cif_entitat>G58544057</cif_entitat>
    <adre_a>AvMeridiana30-32</adre_a>
    <codi_postal>08018</codi_postal>
    <municipi>Barcelona</municipi>
    <tel_fon>932683366</tel_fon>
    <tel_fon_m_bil>690819413</tel_fon_m_bil>
    <correu_electr_nic>info@entrepueblos.org</correu_electr_nic>
    <web>https://www.entrepobles.org</web>
    <ambito>CULTURA_Y_DESARROLLO_COMUNITARIO</ambito>
    <latitud>41.4036</latitud>
    <longitud>2.1874</longitud>
  </entitat>
</registre_ongd>`;

const FIXTURE_CV_CSV = [
  'WKT,id,ni_centro,tipo_centro,nombre,max,entidad,domici,leyenda,cod_ine_mun,provincia,comarca,municipio,sector,clasificacion,pobtotal,email,telefono,f_resolu,x_25830,y_25830,codigo_postal',
  'POINT (714093 4317869),310,1243,CENTRO OCUPACIONAL,CENTRO OCUPACIONAL LA COSTERA CANAL,75,ASPROMIVISE,"calle VALERIO CATULO, 1",Entidad Privada,46145,València/Valencia,la Costera,Xàtiva,PERSONAS CON DISCAPACIDAD,PERSONAS CON DISCAPACIDAD,28973,centro@example.org,962283801,1997-06-12 00:00:00,714093,4317869,46800',
].join('\n');

test('E2E Entrega 2: las 5 APIs independientes, OpenAPI, Carga -> Wrappers -> Almacén -> Búsqueda + Mapa + Frontends + Borrado', async () => {
  const dirTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ongd-e2e-'));
  const rutaDb = path.join(dirTmp, 'almacen-local.json');
  const dirSalida = path.join(dirTmp, 'salida');

  const sCan = crearWrapperCAN();
  const sCat = crearWrapperCAT();
  const sCv = crearWrapperCV();

  const [urlCan, urlCat, urlCv] = await Promise.all([escuchar(sCan), escuchar(sCat), escuchar(sCv)]);

  const almacen = new AlmacenArchivo(rutaDb);
  const repositorio = new RepositorioArchivo(rutaDb);

  const sCarga = crearApiCarga({
    puerto: 0,
    dirDatos: path.join(RAIZ, 'data/input'),
    dirSalida,
    geocodificarLocalizacion: false,
    usarWrappers: true,
    wrapperUrls: {
      CAN: `${urlCan}/api/wrapper/can`,
      CAT: `${urlCat}/api/wrapper/cat`,
      CV: `${urlCv}/api/wrapper/cv`,
    },
    maxBytes: 10 * 1024 * 1024,
  }, almacen);

  const sBusqueda = crearApiBusqueda({ puerto: 0 }, repositorio);
  const [urlCarga, urlBusqueda] = await Promise.all([escuchar(sCarga), escuchar(sBusqueda)]);
  const sFrontend = crearServidorFrontend({
    puerto: 0,
    host: '127.0.0.1',
    apiCargaUrl: urlCarga,
    apiBusquedaUrl: urlBusqueda,
  });
  const urlFrontend = await escuchar(sFrontend);

  try {
    // 1. Verificar /health, /openapi.json y /docs en las 5 APIs
    for (const [nombre, base] of [
      ['wrapper-canarias', urlCan],
      ['wrapper-catalunya', urlCat],
      ['wrapper-valenciana', urlCv],
      ['api-carga', urlCarga],
      ['api-busqueda', urlBusqueda],
    ]) {
      const h = await fetch(`${base}/health`);
      assert.equal(h.status, 200, `${nombre} /health`);
      const hJson = await h.json();
      assert.equal(hJson.estado, 'ok');
      assert.equal(hJson.servicio, nombre);

      const oa = await fetch(`${base}/openapi.json`);
      assert.equal(oa.status, 200, `${nombre} /openapi.json`);
      const spec = await oa.json();
      assert.equal(spec.openapi, '3.0.3');

      const docs = await fetch(`${base}/docs`);
      assert.equal(docs.status, 200, `${nombre} /docs`);
      const html = await docs.text();
      assert.match(html, /\/openapi\.json/);
    }

    // 2. Cargar las 3 fuentes vía API de Carga pasando por los 3 Wrappers HTTP
    const resCarga = await fetch(`${urlCarga}/api/carga`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fuentes: [
          { fuente: 'CAN', contenido: FIXTURE_CAN_JSON },
          { fuente: 'CAT', contenido: FIXTURE_CAT_XML },
          { fuente: 'CV', contenido: FIXTURE_CV_CSV },
        ],
      }),
    });
    assert.equal(resCarga.status, 200);
    const bodyCarga = await resCarga.json();
    assert.equal(bodyCarga.resultados.length, 3);
    for (const r of bodyCarga.resultados) {
      assert.equal(r.estado, 'cargada', `Fuente ${r.fuente}: ${r.mensaje}`);
      assert.ok(r.informe, `Debe devolver informe para interfaz (${r.fuente})`);
      assert.ok(r.entrega?.informeTxt?.length > 0, `Debe devolver informe descargable TXT (${r.fuente})`);
      assert.ok(r.entrega?.datosTxt?.length > 0, `Debe devolver datos descargables TXT (${r.fuente})`);
      assert.ok(Array.isArray(r.entidades) && r.entidades.length === 1, `Debe devolver entidades subidas (${r.fuente})`);
    }
    assert.equal(bodyCarga.estado.totales.entidades, 3);

    // 3. Verificar API de Búsqueda (sin latitud/longitud)
    const resBusqTodas = await fetch(`${urlBusqueda}/api/busqueda`);
    assert.equal(resBusqTodas.status, 200);
    const busqTodas = await resBusqTodas.json();
    assert.equal(busqTodas.total, 3);
    for (const ent of busqTodas.resultados) {
      assert.equal('latitud' in ent, false, 'La búsqueda no debe devolver latitud');
      assert.equal('longitud' in ent, false, 'La búsqueda no debe devolver longitud');
    }

    // Búsqueda filtrada por ámbito y provincia
    const resBusqFiltrada = await fetch(`${urlBusqueda}/api/busqueda?ambito=DISCAPACIDAD&provincia=46`);
    assert.equal(resBusqFiltrada.status, 200);
    const busqFiltrada = await resBusqFiltrada.json();
    assert.equal(busqFiltrada.total, 1);
    assert.equal(busqFiltrada.resultados[0].cod_entidad, 'CV:310');
    assert.equal(busqFiltrada.resultados[0].localidad.nombre, 'Xàtiva');

    // Catálogo de filtros poblado desde la DB compartida
    const resFiltros = await fetch(`${urlBusqueda}/api/busqueda/filtros`);
    assert.equal(resFiltros.status, 200);
    const filtros = await resFiltros.json();
    assert.equal(filtros.provincias.length, 3);
    assert.equal(filtros.localidades.length, 3);

    // 4. Verificar API de Mapa (independiente, sin filtros, campos esenciales para OpenLayers)
    const resMapa = await fetch(`${urlBusqueda}/api/mapa`);
    assert.equal(resMapa.status, 200);
    const mapa = await resMapa.json();
    assert.equal(mapa.total, 3);
    for (const p of mapa.puntos) {
      assert.deepEqual(
        Object.keys(p).sort(),
        ['ambito', 'cod_entidad', 'direccion', 'latitud', 'localidad', 'longitud', 'nombre', 'provincia'],
      );
      assert.equal(typeof p.latitud, 'number');
      assert.equal(typeof p.longitud, 'number');
    }

    // Independencia estricta: /api/mapa rechaza parámetros de filtro
    const resMapaFiltro = await fetch(`${urlBusqueda}/api/mapa?ambito=DISCAPACIDAD`);
    assert.equal(resMapaFiltro.status, 400);

    // 5. Verificar Frontend independiente (Carga y Búsqueda + config.js) y que las APIs ya no sirven HTML/estáticos
    for (const [ruta, regex] of [
      [`${urlFrontend}/carga`, /Carga del almacén de datos/],
      [`${urlFrontend}/web/carga.js`, /resolverBaseApiCarga/],
      [`${urlFrontend}/busqueda`, /OpenLayers/],
      [`${urlFrontend}/web/busqueda.js`, /\/api\/mapa/],
      [`${urlFrontend}/config.js`, new RegExp(urlCarga.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
    ]) {
      const r = await fetch(ruta);
      assert.equal(r.status, 200, `Frontend ${ruta}`);
      const txt = await r.text();
      assert.match(txt, regex);
    }
    for (const rutaDesacoplada of [
      `${urlCarga}/carga`,
      `${urlCarga}/busqueda`,
      `${urlCarga}/web/carga.js`,
      `${urlBusqueda}/busqueda`,
      `${urlBusqueda}/web/busqueda.js`,
    ]) {
      const r = await fetch(rutaDesacoplada);
      assert.equal(r.status, 404, `La API no debe servir estáticos en ${rutaDesacoplada}`);
    }

    // 6. Borrado de DB desde API de Carga reflejado inmediatamente en API de Búsqueda y Mapa
    const resBorrar = await fetch(`${urlCarga}/api/almacen`, {
      method: 'DELETE',
      headers: { 'X-Confirmar': 'borrar' },
    });
    assert.equal(resBorrar.status, 200);

    const [busqPost, mapaPost] = await Promise.all([
      fetch(`${urlBusqueda}/api/busqueda`).then(r => r.json()),
      fetch(`${urlBusqueda}/api/mapa`).then(r => r.json()),
    ]);
    assert.equal(busqPost.total, 0);
    assert.equal(mapaPost.total, 0);
  } finally {
    await Promise.all([cerrar(sFrontend), cerrar(sCarga), cerrar(sBusqueda), cerrar(sCan), cerrar(sCat), cerrar(sCv)]);
    await fs.rm(dirTmp, { recursive: true, force: true });
  }
});

test('Lanzador tools/start-all.mjs levanta las 5 APIs y el Frontend en 6 procesos independientes y cierra limpiamente', async () => {
  const dirTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ongd-start-all-'));
  const rutaDb = path.join(dirTmp, 'almacen-local.json');
  const [pCarga, pBusq, pCan, pCat, pCv, pFront] = await Promise.all([
    puertoLibre(), puertoLibre(), puertoLibre(), puertoLibre(), puertoLibre(), puertoLibre(),
  ]);

  const hijo = spawn(process.execPath, [path.join(RAIZ, 'tools/start-all.mjs')], {
    cwd: RAIZ,
    env: {
      ...process.env,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      PORT: String(pCarga),
      API_BUSQUEDA_PORT: String(pBusq),
      WRAPPER_CAN_PORT: String(pCan),
      WRAPPER_CAT_PORT: String(pCat),
      WRAPPER_CV_PORT: String(pCv),
      FRONTEND_PORT: String(pFront),
      LOCAL_DB_FILE: rutaDb,
      OUTPUT_DIR: path.join(dirTmp, 'salida'),
      GEOCODIFICAR_LOCALIZACION: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  hijo.stdout.on('data', c => { stdout += c.toString(); });
  let stderr = '';
  hijo.stderr.on('data', c => { stderr += c.toString(); });

  try {
    // Esperar a que las 5 APIs y el Frontend respondan /health y start-all imprima el resumen
    const puertos = [pCarga, pBusq, pCan, pCat, pCv, pFront];
    const inicio = Date.now();
    while (Date.now() - inicio < 8000) {
      const resultados = await Promise.all(puertos.map(async p => {
        try { return (await fetch(`http://127.0.0.1:${p}/health`)).ok; } catch { return false; }
      }));
      if (resultados.every(Boolean) && /5 APIs \+ Frontend independiente en ejecución/.test(stdout)) break;
      await new Promise(r => setTimeout(r, 150));
    }

    for (const [p, servicio] of [
      [pCarga, 'api-carga'],
      [pBusq, 'api-busqueda'],
      [pCan, 'wrapper-canarias'],
      [pCat, 'wrapper-catalunya'],
      [pCv, 'wrapper-valenciana'],
      [pFront, 'frontend'],
    ]) {
      const r = await fetch(`http://127.0.0.1:${p}/health`);
      assert.equal(r.status, 200, `Puerto ${p} (${servicio}) stderr=${stderr}`);
      const j = await r.json();
      assert.equal(j.servicio, servicio);
    }

    // Probar carga -> búsqueda entre los procesos independientes reales
    const rCarga = await fetch(`http://127.0.0.1:${pCarga}/api/carga`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fuentes: [{ fuente: 'CV', contenido: FIXTURE_CV_CSV }] }),
    });
    assert.equal(rCarga.status, 200);
    const jCarga = await rCarga.json();
    assert.equal(jCarga.resultados[0].estado, 'cargada');

    const rMapa = await fetch(`http://127.0.0.1:${pBusq}/api/mapa`);
    assert.equal(rMapa.status, 200);
    const jMapa = await rMapa.json();
    assert.equal(jMapa.total, 1);
    assert.equal(jMapa.puntos[0].cod_entidad, 'CV:310');
  } finally {
    hijo.kill('SIGTERM');
    await new Promise(resolve => hijo.once('exit', resolve));
    await fs.rm(dirTmp, { recursive: true, force: true });
  }
  assert.match(stdout, /5 APIs \+ Frontend independiente en ejecución/);
});
