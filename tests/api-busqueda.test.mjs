import test from 'node:test';
import assert from 'node:assert/strict';
import { cargarConfig } from '../api-busqueda/config.mjs';
import { AMBITOS, FUENTES } from '../api-busqueda/busqueda.mjs';
import {
  ErrorRepositorio,
  RepositorioMemoria,
  RepositorioSupabase,
} from '../api-busqueda/repositorio.mjs';
import { crearServidor } from '../api-busqueda/server.mjs';

const CLAVES_RESULTADO_BUSQUEDA = [
  'ambito',
  'cod_entidad',
  'codigo_postal',
  'contacto',
  'descripcion',
  'direccion',
  'fuente',
  'localidad',
  'nombre',
  'provincia',
  'url',
];

const CLAVES_PUNTO_MAPA = [
  'ambito',
  'cod_entidad',
  'direccion',
  'latitud',
  'localidad',
  'longitud',
  'nombre',
  'provincia',
];

const ENTIDADES_MUESTRA = [
  {
    cod_entidad: 'CV:310',
    nombre: 'CENTRO OCUPACIONAL LA COSTERA CANAL',
    ambito: 'DISCAPACIDAD',
    direccion: 'calle VALERIO CATULO, 1',
    codigo_postal: '46800',
    latitud: 38.9889,
    longitud: -0.5189,
    descripcion: 'Atención integral e inserción sociolaboral para personas con diversidad funcional.',
    contacto: '962270000',
    url: null,
    fuente: 'CV',
    en_localidad: {
      codigo: '46145',
      nombre: 'Xàtiva',
      en_provincia: { codigo: '46', nombre: 'València/Valencia' },
    },
  },
  {
    cod_entidad: 'CAT:612',
    nombre: 'Associació Catalana de Salut Mental',
    ambito: 'SALUD_MENTAL',
    direccion: 'Carrer de Balmes, 42',
    codigo_postal: '08007',
    latitud: 41.3891,
    longitud: 2.1623,
    descripcion: 'Acompañamiento psicológico y rehabilitación comunitaria.',
    contacto: '934000111',
    url: 'https://salutmental.cat',
    fuente: 'CAT',
    en_localidad: {
      codigo: '08019',
      nombre: 'Barcelona',
      en_provincia: { codigo: '08', nombre: 'Barcelona' },
    },
  },
  {
    cod_entidad: 'CAN:101',
    nombre: 'Fundación Educación y Juventud Atlántica',
    ambito: 'EDUCACION_Y_FORMACION',
    direccion: 'Avenida de León y Castillo, 15',
    codigo_postal: '35003',
    latitud: 28.1112,
    longitud: -15.4178,
    descripcion: 'Programas de formación profesional y apoyo escolar.',
    contacto: '928111222',
    url: 'https://educacioncanarias.org',
    fuente: 'CAN',
    en_localidad: {
      codigo: '35016',
      nombre: 'Las Palmas de Gran Canaria',
      en_provincia: { codigo: '35', nombre: 'Las Palmas' },
    },
  },
  {
    cod_entidad: 'CV:999',
    nombre: 'Residencia Mayores del Turia',
    ambito: 'MAYORES',
    direccion: 'Avenida del Puerto, 88',
    codigo_postal: '46023',
    latitud: null,
    longitud: null,
    descripcion: 'Centro de día y atención sociosanitaria para mayores.',
    contacto: '963333444',
    url: 'https://mayoresturia.es',
    fuente: 'CV',
    en_localidad: {
      codigo: '46250',
      nombre: 'València',
      en_provincia: { codigo: '46', nombre: 'València/Valencia' },
    },
  },
];

async function levantarServidor(repositorio) {
  const servidor = crearServidor({}, repositorio);
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  const { port } = servidor.address();
  return {
    base: `http://127.0.0.1:${port}`,
    cerrar: () => new Promise(resolve => servidor.close(resolve)),
  };
}

test('cargarConfig respeta prioridad de puertos API_BUSQUEDA_PORT > BUSQUEDA_PORT > PORT > 3001', () => {
  assert.equal(cargarConfig({ API_BUSQUEDA_PORT: '3101', BUSQUEDA_PORT: '3102', PORT: '3103' }).puerto, 3101);
  assert.equal(cargarConfig({ BUSQUEDA_PORT: '3102', PORT: '3103' }).puerto, 3102);
  assert.equal(cargarConfig({ PORT: '3103' }).puerto, 3103);
  assert.equal(cargarConfig({ API_BUSQUEDA_PORT: '', BUSQUEDA_PORT: '', PORT: '' }).puerto, 3001);
});

test('Endpoints de sistema: /health, /openapi.json, /docs y CORS OPTIONS', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    // GET /health
    const rHealth = await fetch(`${srv.base}/health`);
    assert.equal(rHealth.status, 200);
    assert.equal(rHealth.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await rHealth.json(), {
      estado: 'ok',
      servicio: 'api-busqueda',
      almacen: 'memoria',
    });

    // GET /openapi.json
    const rOpenapi = await fetch(`${srv.base}/openapi.json`);
    assert.equal(rOpenapi.status, 200);
    const spec = await rOpenapi.json();
    assert.equal(spec.openapi, '3.0.3');
    assert.equal(spec.servers[0].url, 'http://127.0.0.1:3001');
    for (const ruta of ['/health', '/openapi.json', '/docs', '/api/busqueda', '/api/busqueda/filtros', '/api/mapa']) {
      assert.ok(spec.paths[ruta], `Falta path ${ruta} en openapi.json`);
    }

    const resBusquedaProps = Object.keys(spec.components.schemas.ResultadoBusqueda.properties).sort();
    assert.deepEqual(resBusquedaProps, CLAVES_RESULTADO_BUSQUEDA);
    assert.equal('latitud' in spec.components.schemas.ResultadoBusqueda.properties, false);
    assert.equal('longitud' in spec.components.schemas.ResultadoBusqueda.properties, false);

    const puntoMapaProps = Object.keys(spec.components.schemas.PuntoMapa.properties).sort();
    assert.deepEqual(puntoMapaProps, CLAVES_PUNTO_MAPA);
    assert.deepEqual(spec.components.schemas.Ambito.enum, [...AMBITOS]);

    // GET /docs
    const rDocs = await fetch(`${srv.base}/docs`);
    assert.equal(rDocs.status, 200);
    assert.match(rDocs.headers.get('content-type') ?? '', /text\/html/i);
    const html = await rDocs.text();
    assert.match(html, /SwaggerUIBundle/);
    assert.match(html, /\/openapi\.json/);

    // OPTIONS preflight
    const rOpt = await fetch(`${srv.base}/api/busqueda`, { method: 'OPTIONS' });
    assert.equal(rOpt.status, 204);
    assert.equal(rOpt.headers.get('access-control-allow-origin'), '*');
    assert.match(rOpt.headers.get('access-control-allow-methods') ?? '', /GET/);
    assert.match(rOpt.headers.get('access-control-allow-methods') ?? '', /OPTIONS/);
  } finally {
    await srv.cerrar();
  }
});

test('GET /api/busqueda filtra correctamente, pagina y nunca devuelve latitud ni longitud', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    // Sin filtros
    const rTodos = await fetch(`${srv.base}/api/busqueda`);
    assert.equal(rTodos.status, 200);
    const todos = await rTodos.json();
    assert.equal(todos.total, 4);
    assert.equal(todos.devueltos, 4);
    assert.deepEqual(todos.filtros_aplicados, {});
    for (const item of todos.resultados) {
      assert.deepEqual(Object.keys(item).sort(), CLAVES_RESULTADO_BUSQUEDA);
      assert.equal('latitud' in item, false);
      assert.equal('longitud' in item, false);
      assert.deepEqual(Object.keys(item.localidad).sort(), ['codigo', 'nombre']);
      assert.deepEqual(Object.keys(item.provincia).sort(), ['codigo', 'nombre']);
    }

    // Por ambito
    const rAmbito = await (await fetch(`${srv.base}/api/busqueda?ambito=DISCAPACIDAD`)).json();
    assert.equal(rAmbito.total, 1);
    assert.equal(rAmbito.resultados[0].cod_entidad, 'CV:310');
    assert.deepEqual(rAmbito.filtros_aplicados, { ambito: 'DISCAPACIDAD' });

    // Por provincia (código 2 dígitos)
    const rProvCod = await (await fetch(`${srv.base}/api/busqueda?provincia=46`)).json();
    assert.equal(rProvCod.total, 2);
    assert.deepEqual(
      rProvCod.resultados.map(r => r.cod_entidad),
      ['CV:310', 'CV:999'],
    );

    // Por provincia (nombre parcial insensible a tildes/mayúsculas)
    const rProvNom = await (await fetch(`${srv.base}/api/busqueda?provincia=valencia`)).json();
    assert.equal(rProvNom.total, 2);

    // Por localidad (código 5 dígitos)
    const rLocCod = await (await fetch(`${srv.base}/api/busqueda?localidad=46145`)).json();
    assert.equal(rLocCod.total, 1);
    assert.equal(rLocCod.resultados[0].cod_entidad, 'CV:310');

    // Por localidad (nombre parcial insensible a tildes)
    const rLocNom = await (await fetch(`${srv.base}/api/busqueda?localidad=xativa`)).json();
    assert.equal(rLocNom.total, 1);
    assert.equal(rLocNom.resultados[0].cod_entidad, 'CV:310');

    // Por codigo_postal
    const rCp = await (await fetch(`${srv.base}/api/busqueda?codigo_postal=08007`)).json();
    assert.equal(rCp.total, 1);
    assert.equal(rCp.resultados[0].cod_entidad, 'CAT:612');

    // Por fuente
    const rFuente = await (await fetch(`${srv.base}/api/busqueda?fuente=CAN`)).json();
    assert.equal(rFuente.total, 1);
    assert.equal(rFuente.resultados[0].cod_entidad, 'CAN:101');

    // Por nombre parcial
    const rNombre = await (await fetch(`${srv.base}/api/busqueda?nombre=turia`)).json();
    assert.equal(rNombre.total, 1);
    assert.equal(rNombre.resultados[0].cod_entidad, 'CV:999');

    // Por texto libre q (insensible a tildes, busca en nombre, descripcion y direccion)
    const rQDesc = await (await fetch(`${srv.base}/api/busqueda?q=psicologico`)).json();
    assert.equal(rQDesc.total, 1);
    assert.equal(rQDesc.resultados[0].cod_entidad, 'CAT:612');

    const rQDir = await (await fetch(`${srv.base}/api/busqueda?q=leon+y+castillo`)).json();
    assert.equal(rQDir.total, 1);
    assert.equal(rQDir.resultados[0].cod_entidad, 'CAN:101');

    const rQNom = await (await fetch(`${srv.base}/api/busqueda?q=educacion`)).json();
    assert.equal(rQNom.total, 1);
    assert.equal(rQNom.resultados[0].cod_entidad, 'CAN:101');

    // Filtros combinados con AND
    const rComb = await (await fetch(`${srv.base}/api/busqueda?fuente=CV&provincia=46&ambito=MAYORES`)).json();
    assert.equal(rComb.total, 1);
    assert.equal(rComb.resultados[0].cod_entidad, 'CV:999');

    // Paginación (limite y desplazamiento)
    const rPag = await (await fetch(`${srv.base}/api/busqueda?limite=2&desplazamiento=1`)).json();
    assert.equal(rPag.total, 4);
    assert.equal(rPag.devueltos, 2);
    assert.deepEqual(rPag.filtros_aplicados, { limite: 2, desplazamiento: 1 });
    assert.deepEqual(
      rPag.resultados.map(r => r.cod_entidad),
      todos.resultados.slice(1, 3).map(r => r.cod_entidad),
    );
  } finally {
    await srv.cerrar();
  }
});

test('GET /api/busqueda rechaza con 400 PARAMETRO_NO_VALIDO los parámetros inválidos', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    const casosInvalidos = [
      'ambito=NO_EXISTE',
      'ambito=discapacidad',
      'fuente=MAD',
      'codigo_postal=4680',
      'codigo_postal=4680A',
      'limite=0',
      'limite=501',
      'limite=-5',
      'limite=1.5',
      'limite=abc',
      'desplazamiento=-1',
      'desplazamiento=2.5',
      'desplazamiento=xyz',
    ];

    for (const qs of casosInvalidos) {
      const res = await fetch(`${srv.base}/api/busqueda?${qs}`);
      assert.equal(res.status, 400, `Esperado 400 para ?${qs}`);
      const body = await res.json();
      assert.equal(body.error, 'PARAMETRO_NO_VALIDO', `Código esperado PARAMETRO_NO_VALIDO para ?${qs}`);
      assert.ok(body.mensaje);
    }
  } finally {
    await srv.cerrar();
  }
});

test('GET /api/mapa devuelve todos los puntos geolocalizados con los 8 campos esenciales y rechaza filtros', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    const res = await fetch(`${srv.base}/api/mapa`);
    assert.equal(res.status, 200);
    const body = await res.json();

    // CV:999 no tiene coordenadas y debe omitirse
    assert.equal(body.total, 3);
    assert.equal(body.puntos.length, 3);
    assert.equal(body.puntos.some(p => p.cod_entidad === 'CV:999'), false);

    for (const punto of body.puntos) {
      assert.deepEqual(Object.keys(punto).sort(), CLAVES_PUNTO_MAPA);
      assert.equal(typeof punto.latitud, 'number');
      assert.equal(typeof punto.longitud, 'number');
      assert.equal(typeof punto.localidad, 'string');
      assert.equal(typeof punto.provincia, 'string');
    }

    const xativa = body.puntos.find(p => p.cod_entidad === 'CV:310');
    assert.deepEqual(xativa, {
      cod_entidad: 'CV:310',
      nombre: 'CENTRO OCUPACIONAL LA COSTERA CANAL',
      ambito: 'DISCAPACIDAD',
      direccion: 'calle VALERIO CATULO, 1',
      localidad: 'Xàtiva',
      provincia: 'València/Valencia',
      latitud: 38.9889,
      longitud: -0.5189,
    });

    // Rechazar cualquier filtro en /api/mapa
    const rConFiltro = await fetch(`${srv.base}/api/mapa?provincia=46&ambito=DISCAPACIDAD`);
    assert.equal(rConFiltro.status, 400);
    const err = await rConFiltro.json();
    assert.equal(err.error, 'PARAMETRO_NO_VALIDO');
    assert.match(err.mensaje, /sin filtros/i);
    assert.deepEqual(err.detalles.parametros, ['provincia', 'ambito']);
  } finally {
    await srv.cerrar();
  }
});

test('GET /api/busqueda/filtros devuelve ambitos, fuentes, provincias y localidades ordenados', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    const res = await fetch(`${srv.base}/api/busqueda/filtros`);
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.deepEqual(body.ambitos, [...AMBITOS]);
    assert.deepEqual(body.fuentes, [...FUENTES]);
    assert.deepEqual(body.provincias, [
      { codigo: '08', nombre: 'Barcelona' },
      { codigo: '35', nombre: 'Las Palmas' },
      { codigo: '46', nombre: 'València/Valencia' },
    ]);
    assert.deepEqual(body.localidades, [
      { codigo: '08019', nombre: 'Barcelona', provincia_codigo: '08' },
      { codigo: '35016', nombre: 'Las Palmas de Gran Canaria', provincia_codigo: '35' },
      { codigo: '46250', nombre: 'València', provincia_codigo: '46' },
      { codigo: '46145', nombre: 'Xàtiva', provincia_codigo: '46' },
    ]);
  } finally {
    await srv.cerrar();
  }
});

test('RepositorioMemoria acepta también una instancia tipo AlmacenMemoria con entidades Map', async () => {
  const almacenSimulado = {
    entidades: new Map(ENTIDADES_MUESTRA.map(e => [e.cod_entidad, e])),
  };
  const repo = new RepositorioMemoria(almacenSimulado);

  const busqueda = await repo.buscar({ fuente: 'CAT' });
  assert.equal(busqueda.total, 1);
  assert.equal(busqueda.resultados[0].cod_entidad, 'CAT:612');
  assert.equal('latitud' in busqueda.resultados[0], false);

  const puntos = await repo.listarParaMapa();
  assert.equal(puntos.length, 3);
});

test('RepositorioSupabase construye consultas PostgREST exactas, lee Content-Range y gestiona errores', async () => {
  const llamadas = [];
  const fetchMock = async (url, init) => {
    llamadas.push({ url, init });
    const parsed = new URL(url);

    if (parsed.pathname.endsWith('/rest/v1/entidad') && parsed.searchParams.get('latitud') === 'not.is.null') {
      return new Response(
        JSON.stringify([
          {
            cod_entidad: 'CV:310',
            nombre: 'CENTRO OCUPACIONAL LA COSTERA CANAL',
            ambito: 'DISCAPACIDAD',
            direccion: 'calle VALERIO CATULO, 1',
            latitud: 38.9889,
            longitud: -0.5189,
            localidad: { nombre: 'Xàtiva', provincia: { nombre: 'València/Valencia' } },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (parsed.pathname.endsWith('/rest/v1/entidad')) {
      return new Response(
        JSON.stringify([
          {
            cod_entidad: 'CV:310',
            nombre: 'CENTRO OCUPACIONAL LA COSTERA CANAL',
            ambito: 'DISCAPACIDAD',
            direccion: 'calle VALERIO CATULO, 1',
            codigo_postal: '46800',
            descripcion: 'Centro ocupacional',
            contacto: '962270000',
            url: null,
            fuente: 'CV',
            localidad: {
              codigo: '46145',
              nombre: 'Xàtiva',
              provincia: { codigo: '46', nombre: 'València/Valencia' },
            },
          },
        ]),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Range': '0-0/17',
          },
        },
      );
    }

    if (parsed.pathname.endsWith('/rest/v1/provincia')) {
      return new Response(JSON.stringify([{ codigo: '46', nombre: 'València/Valencia' }]), { status: 200 });
    }

    if (parsed.pathname.endsWith('/rest/v1/localidad')) {
      return new Response(
        JSON.stringify([{ codigo: '46145', nombre: 'Xàtiva', provincia_codigo: '46' }]),
        { status: 200 },
      );
    }

    return new Response('[]', { status: 200 });
  };

  const repo = new RepositorioSupabase({
    url: 'https://demo.supabase.co/',
    clave: 'clave-secreta',
    fetchFn: fetchMock,
  });

  // 1. buscar() con códigos y filtros
  const rBusq = await repo.buscar({
    ambito: 'DISCAPACIDAD',
    fuente: 'CV',
    codigo_postal: '46800',
    provincia: '46',
    localidad: '46145',
    nombre: 'Costera',
    q: 'ocupacional',
    limite: 10,
    desplazamiento: 5,
  });
  assert.equal(rBusq.total, 17);
  assert.equal(rBusq.resultados.length, 1);
  assert.deepEqual(Object.keys(rBusq.resultados[0]).sort(), CLAVES_RESULTADO_BUSQUEDA);

  const llamadaBusq = llamadas[0];
  assert.equal(llamadaBusq.init.headers.apikey, 'clave-secreta');
  assert.equal(llamadaBusq.init.headers.Authorization, 'Bearer clave-secreta');
  assert.equal(llamadaBusq.init.headers.Prefer, 'count=exact');

  const spBusq = new URL(llamadaBusq.url).searchParams;
  const selectBusq = spBusq.get('select');
  assert.equal(
    selectBusq,
    'cod_entidad,nombre,ambito,direccion,codigo_postal,descripcion,contacto,url,fuente,localidad!inner(codigo,nombre,provincia!inner(codigo,nombre))',
  );
  assert.equal(selectBusq.includes('latitud'), false);
  assert.equal(selectBusq.includes('longitud'), false);
  assert.equal(spBusq.get('ambito'), 'eq.DISCAPACIDAD');
  assert.equal(spBusq.get('fuente'), 'eq.CV');
  assert.equal(spBusq.get('codigo_postal'), 'eq.46800');
  assert.equal(spBusq.get('localidad_codigo'), 'eq.46145');
  assert.equal(spBusq.get('localidad.provincia_codigo'), 'eq.46');
  assert.equal(spBusq.get('nombre'), 'ilike.*Costera*');
  assert.equal(spBusq.get('or'), '(nombre.ilike.*ocupacional*,descripcion.ilike.*ocupacional*,direccion.ilike.*ocupacional*)');
  assert.equal(spBusq.get('order'), 'nombre.asc');
  assert.equal(spBusq.get('limit'), '10');
  assert.equal(spBusq.get('offset'), '5');

  // 2. buscar() con nombres parciales de provincia y localidad
  await repo.buscar({ provincia: 'Valencia', localidad: 'Xativa' });
  const spNom = new URL(llamadas[1].url).searchParams;
  assert.equal(spNom.get('localidad.provincia.nombre'), 'ilike.*Valencia*');
  assert.equal(spNom.get('localidad.nombre'), 'ilike.*Xativa*');

  // 3. listarParaMapa() sin filtros
  const puntos = await repo.listarParaMapa();
  assert.equal(puntos.length, 1);
  assert.deepEqual(Object.keys(puntos[0]).sort(), CLAVES_PUNTO_MAPA);
  const spMapa = new URL(llamadas[2].url).searchParams;
  assert.equal(
    spMapa.get('select'),
    'cod_entidad,nombre,ambito,direccion,latitud,longitud,localidad!inner(nombre,provincia!inner(nombre))',
  );
  assert.equal(spMapa.get('latitud'), 'not.is.null');
  assert.equal(spMapa.get('longitud'), 'not.is.null');
  assert.equal(spMapa.get('order'), 'nombre.asc');
  assert.deepEqual([...spMapa.keys()].sort(), ['latitud', 'longitud', 'order', 'select']);

  // 4. listarFiltros()
  const filtros = await repo.listarFiltros();
  assert.deepEqual(filtros.provincias, [{ codigo: '46', nombre: 'València/Valencia' }]);
  assert.deepEqual(filtros.localidades, [{ codigo: '46145', nombre: 'Xàtiva', provincia_codigo: '46' }]);

  // 5. Errores 401, 500 y error de red + mapeo HTTP en servidor
  const repo401 = new RepositorioSupabase({
    url: 'https://demo.supabase.co',
    clave: 'mala',
    fetchFn: async () => new Response(JSON.stringify({ message: 'Invalid API key' }), { status: 401 }),
  });
  await assert.rejects(() => repo401.buscar({}), err => err instanceof ErrorRepositorio && err.codigo === 'CLAVE_NO_VALIDA');

  const repo500 = new RepositorioSupabase({
    url: 'https://demo.supabase.co',
    clave: 'ok',
    fetchFn: async () => new Response(JSON.stringify({ message: 'Internal error' }), { status: 500 }),
  });
  await assert.rejects(() => repo500.listarParaMapa(), err => err instanceof ErrorRepositorio && err.codigo === 'ERROR_ALMACEN');

  const repoRed = new RepositorioSupabase({
    url: 'https://demo.supabase.co',
    clave: 'ok',
    fetchFn: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await assert.rejects(() => repoRed.listarFiltros(), err => err instanceof ErrorRepositorio && err.codigo === 'SIN_CONEXION');

  // Comprobar mapeo HTTP en servidor para errores de repositorio
  const srv401 = await levantarServidor(repo401);
  try {
    const r = await fetch(`${srv401.base}/api/busqueda`);
    assert.equal(r.status, 500);
    assert.equal((await r.json()).error, 'CLAVE_NO_VALIDA');
  } finally {
    await srv401.cerrar();
  }

  const srvRed = await levantarServidor(repoRed);
  try {
    const r = await fetch(`${srvRed.base}/api/mapa`);
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, 'SIN_CONEXION');
  } finally {
    await srvRed.cerrar();
  }

  const srv500 = await levantarServidor(repo500);
  try {
    const r = await fetch(`${srv500.base}/api/mapa`);
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, 'ERROR_ALMACEN');
  } finally {
    await srv500.cerrar();
  }
});

test('Rutas desconocidas devuelven 404 y métodos no permitidos devuelven 405 con Allow', async () => {
  const repo = new RepositorioMemoria(ENTIDADES_MUESTRA);
  const srv = await levantarServidor(repo);
  try {
    const r404 = await fetch(`${srv.base}/api/no-existe`);
    assert.equal(r404.status, 404);
    assert.equal((await r404.json()).error, 'NO_ENCONTRADO');

    for (const ruta of ['/health', '/openapi.json', '/docs', '/api/busqueda', '/api/busqueda/filtros', '/api/mapa']) {
      const r405 = await fetch(`${srv.base}${ruta}`, { method: 'POST' });
      assert.equal(r405.status, 405, `Esperado 405 para POST ${ruta}`);
      assert.equal(r405.headers.get('allow'), 'GET, OPTIONS');
      assert.equal((await r405.json()).error, 'METODO_NO_PERMITIDO');
    }
  } finally {
    await srv.cerrar();
  }
});
