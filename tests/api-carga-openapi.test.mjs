import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { crearServidor as crearServidorCarga } from '../api/server.mjs';
import { cargarConfig } from '../api/config.mjs';
import { AlmacenMemoria } from '../api/almacen-memoria.mjs';
import { crearServidor as crearWrapperCAN } from '../wrappers/canarias/server.mjs';
import { crearServidor as crearWrapperCAT } from '../wrappers/catalunya/server.mjs';
import { crearServidor as crearWrapperCV } from '../wrappers/valenciana/server.mjs';
import { convertirCAN } from '../wrappers/canarias/wrapper.mjs';
import { convertirCAT } from '../wrappers/catalunya/wrapper.mjs';
import { convertirCV } from '../wrappers/valenciana/wrapper.mjs';
import { extraerCAN } from '../extractors/canarias/extractor.mjs';
import { extraerCV } from '../extractors/valenciana/extractor.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { extraerCAT } = require('../extractors/catalunya/extractor.js');

const FIXTURE_CV = [
  'WKT,id,ni_centro,tipo_centro,nombre,max,entidad,domici,leyenda,cod_ine_mun,provincia,comarca,municipio,sector,clasificacion,pobtotal,email,telefono,f_resolu,x_25830,y_25830,codigo_postal',
  'POINT (724558 4371330),1491,11119,VIVIENDAS TUTELADAS,Accem - V.T. colect. desfavorecidos Cuenca,4,ACCEM,"C/ Cuenca, nº 89, planta 1ª pta. 2",Entidad Privada,46250,València/Valencia,València,València,POBLACIÓN EN GENERAL Y COLECTIVOS SOCIALMENTE DESFAVORECIDOS,POBLACIÓN EN GENERAL Y COLECTIVOS SOCIALMENTE DESFAVORECIDOS,790201,agomezc@accem.es,963496977,2022-07-15 00:00:00,724558,4371330,46007',
  'POINT (750986 4430490),394,1440,OTROS CENTROS PARA PERSONAS CON DIVERSIDAD FUNCIONAL,CLUB DE CONVIVENCIA (FUNDACION SINDROME DE DOWN),0,"FUNDACION ""SINDROME DE DOWN""","AVDA. DE ALCORA, 132 BAJO",Entidad Privada,12040,Castelló/Castellón,la Plana Alta,Castelló de la Plana,PERSONAS CON DISCAPACIDAD,PERSONAS CON DISCAPACIDAD,170990,INFO@DOWNCASTELLON.COM,964251427,2000-01-13 00:00:00,750986,4430490,12006',
].join('\n');

const FIXTURE_CAN = JSON.stringify([
  {
    nif: 'G00000001',
    denominacion: 'Asociación Canaria de Prueba',
    numero_registro: 'ERE2026CA00001',
    direccion_tipo_via: 'Calle',
    direccion_nombre_via: 'Mayor',
    direccion_numero: '10',
    direccion_complemento: '_U',
    direccion_provincia_id: '35',
    direccion_provincia_nombre: 'Las Palmas',
    direccion_municipio_id: '35016',
    direccion_municipio_nombre: 'Palmas de Gran Canaria (Las)',
    direccion_isla_id: 'GC',
    direccion_isla_nombre: 'Gran Canaria',
    telefono_1: '(34)928414484',
    telefono_2: '_U',
    pagina_web: 'www.ejemplo-can.org',
    area_id: '03',
    area_nombre: 'Discapacidad',
    subarea_id: '_U',
    subarea_nombre: '_U',
    codigo_postal: '35011',
    latitud: 28.1235,
    longitud: -15.4363,
  },
]);

const FIXTURE_CAT = `<?xml version="1.0" encoding="utf-8"?>
<registre_ongd>
  <entitat>
    <n_mero_registre>266</n_mero_registre>
    <nom_de_l_entitat>FundacióServeiGironídePedagogiaSocial</nom_de_l_entitat>
    <naturalesa>Fundació</naturalesa>
    <cif_entitat>G17148693</cif_entitat>
    <adre_a>PlaçaLluísCompanys,12</adre_a>
    <codi_postal>17003</codi_postal>
    <municipi>Girona</municipi>
    <tel_fon>972213050</tel_fon>
    <tel_fon_m_bil />
    <correu_electr_nic>info@fundaciosergiorg</correu_electr_nic>
    <web>http://wwwfundaciosergiorg</web>
    <latitud>41.9818</latitud>
    <longitud>2.8237</longitud>
    <ambito>EDUCACION_Y_FORMACION</ambito>
  </entitat>
</registre_ongd>`;

async function escuchar(servidor) {
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  return servidor.address().port;
}

async function cerrar(servidor) {
  await new Promise(resolve => servidor.close(resolve));
}

async function conEntorno(fn, overridesConfig = {}) {
  const dirSalida = await fs.mkdtemp(path.join(os.tmpdir(), 'ongd-carga-test-'));
  const wCan = crearWrapperCAN();
  const wCat = crearWrapperCAT();
  const wCv = crearWrapperCV();
  const [pCan, pCat, pCv] = await Promise.all([escuchar(wCan), escuchar(wCat), escuchar(wCv)]);

  const almacen = new AlmacenMemoria();
  const config = {
    ...cargarConfig({}),
    supabaseUrl: '',
    supabaseClave: '',
    dirSalida,
    geocodificarLocalizacion: false,
    usarWrappers: true,
    wrapperUrls: {
      CAN: `http://127.0.0.1:${pCan}/api/wrapper/can`,
      CAT: `http://127.0.0.1:${pCat}/api/wrapper/cat`,
      CV: `http://127.0.0.1:${pCv}/api/wrapper/cv`,
    },
    ...overridesConfig,
  };

  const api = crearServidorCarga(config, almacen);
  const pApi = await escuchar(api);
  const base = `http://127.0.0.1:${pApi}`;

  const llamar = async (metodo, ruta, cuerpo, cabeceras = {}) => {
    const resp = await fetch(base + ruta, {
      method: metodo,
      headers: {
        ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...cabeceras,
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await resp.text();
    let datos = null;
    try { datos = JSON.parse(texto); } catch {}
    return { status: resp.status, headers: resp.headers, texto, datos };
  };

  try {
    await fn({ llamar, almacen, base, dirSalida, wrappers: { wCan, wCat, wCv, pCan, pCat, pCv } });
  } finally {
    await Promise.all([cerrar(api), cerrar(wCan), cerrar(wCat), cerrar(wCv)]);
    await fs.rm(dirSalida, { recursive: true, force: true });
  }
}

test('GET /health, GET /openapi.json, GET /docs y OPTIONS cumplen OpenAPI 3.0.3 y CORS', () => conEntorno(async ({ llamar }) => {
  const health = await llamar('GET', '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.datos, { estado: 'ok', servicio: 'api-carga', almacen: 'memoria' });
  assert.equal(health.headers.get('access-control-allow-origin'), '*');

  const spec = await llamar('GET', '/openapi.json');
  assert.equal(spec.status, 200);
  assert.equal(spec.datos.openapi, '3.0.3');
  assert.equal(spec.datos.info.version, '1.0.0');
  assert.ok(spec.datos.servers.some(s => s.url === 'http://127.0.0.1:3000'));

  for (const ruta of ['/health', '/openapi.json', '/api/fuentes', '/api/almacen/estado', '/api/carga', '/api/almacen']) {
    assert.ok(spec.datos.paths[ruta], `falta el path ${ruta} en openapi.json`);
  }

  const schemasRequeridos = [
    'FuenteDescripcion',
    'PeticionCarga',
    'FuenteCargaInput',
    'RespuestaCarga',
    'ResultadoCargaFuente',
    'InformeCarga',
    'ResumenCarga',
    'EntregaDescargable',
    'Entidad',
    'Localidad',
    'Provincia',
    'Ambito',
    'EstadoAlmacen',
    'ResultadoBorrado',
    'RespuestaHealth',
    'ErrorRespuesta',
  ];
  for (const nombre of schemasRequeridos) {
    assert.ok(spec.datos.components.schemas[nombre], `falta el schema ${nombre} en openapi.json`);
  }
  assert.equal(spec.datos.components.schemas.Ambito.enum.length, 12);

  const docs = await llamar('GET', '/docs');
  assert.equal(docs.status, 200);
  assert.match(docs.headers.get('content-type'), /text\/html/i);
  assert.match(docs.texto, /SwaggerUIBundle/);
  assert.match(docs.texto, /\/openapi\.json/);

  const opt = await llamar('OPTIONS', '/api/carga');
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get('access-control-allow-origin'), '*');
  assert.match(opt.headers.get('access-control-allow-methods'), /POST/);
  assert.match(opt.headers.get('access-control-allow-headers'), /X-Confirmar/);
}));

test('GET /api/fuentes, 405 método no permitido y 404 ruta desconocida', () => conEntorno(async ({ llamar }) => {
  const fuentes = await llamar('GET', '/api/fuentes');
  assert.equal(fuentes.status, 200);
  assert.deepEqual(
    fuentes.datos.map(f => [f.id, f.contentType]),
    [
      ['CAT', 'application/xml'],
      ['CV', 'text/csv'],
      ['CAN', 'application/json'],
    ],
  );

  const m405Carga = await llamar('GET', '/api/carga');
  assert.equal(m405Carga.status, 405);
  assert.equal(m405Carga.datos.error, 'METODO_NO_PERMITIDO');

  const m405Almacen = await llamar('POST', '/api/almacen', {});
  assert.equal(m405Almacen.status, 405);
  assert.equal(m405Almacen.datos.error, 'METODO_NO_PERMITIDO');

  const m405Health = await llamar('POST', '/health', {});
  assert.equal(m405Health.status, 405);
  assert.equal(m405Health.datos.error, 'METODO_NO_PERMITIDO');

  const m404 = await llamar('GET', '/api/no-existe');
  assert.equal(m404.status, 404);
  assert.equal(m404.datos.error, 'NO_ENCONTRADO');
}));

test('POST /api/carga procesa CV, CAN y CAT mediante los 3 Wrappers HTTP reales y devuelve informe, entrega y entidades', () => conEntorno(async ({ llamar, almacen, dirSalida }) => {
  const carga = await llamar('POST', '/api/carga', {
    fuentes: [
      { fuente: 'CV', contenido: FIXTURE_CV },
      { fuente: 'CAN', contenido: FIXTURE_CAN },
      { fuente: 'CAT', contenido: FIXTURE_CAT },
    ],
  });

  assert.equal(carga.status, 200);
  assert.equal(carga.datos.resultados.length, 3);

  const porFuente = Object.fromEntries(carga.datos.resultados.map(r => [r.fuente, r]));

  for (const [id, esperadas] of [['CV', 2], ['CAN', 1], ['CAT', 1]]) {
    const r = porFuente[id];
    assert.equal(r.estado, 'cargada', `${id} debe quedar cargada (mensaje: ${r.mensaje})`);
    assert.ok(r.informe && typeof r.informe === 'object', `${id} incluye informe`);
    assert.ok(r.resumen && r.resumen.cargados === esperadas, `${id} resumen.cargados === ${esperadas}`);
    assert.ok(r.entrega && typeof r.entrega.datosTxt === 'string' && r.entrega.datosTxt.length > 0, `${id} entrega.datosTxt`);
    assert.ok(r.entrega && typeof r.entrega.informeTxt === 'string' && r.entrega.informeTxt.length > 0, `${id} entrega.informeTxt`);
    assert.ok(Array.isArray(r.entidades) && r.entidades.length === esperadas, `${id} entidades devueltas`);
    assert.ok(r.entidades.every(e => e.cod_entidad.startsWith(`${id}:`)));

    // Los ficheros TXT de entrega se escriben en dirSalida.
    const contenidoDatos = await fs.readFile(path.join(dirSalida, `Datos_${id}.txt`), 'utf8');
    const contenidoInforme = await fs.readFile(path.join(dirSalida, `Informe_${id}.txt`), 'utf8');
    assert.equal(contenidoDatos, r.entrega.datosTxt);
    assert.equal(contenidoInforme, r.entrega.informeTxt);
  }

  assert.equal(carga.datos.estado.totales.entidades, 4);
  assert.equal(almacen.entidades.size, 4);

  // Bloqueo de doble carga
  const repetida = await llamar('POST', '/api/carga', {
    fuentes: [
      { fuente: 'CV', contenido: FIXTURE_CV },
      { fuente: 'CAN', contenido: FIXTURE_CAN },
      { fuente: 'CAT', contenido: FIXTURE_CAT },
    ],
  });
  assert.equal(repetida.status, 200);
  assert.deepEqual(repetida.datos.resultados.map(r => r.estado), ['ya_cargada', 'ya_cargada', 'ya_cargada']);
  assert.equal(repetida.datos.estado.totales.entidades, 4);
}));

test('POST /api/carga devuelve error_datos cuando el Wrapper rechaza formato inválido con 400', () => conEntorno(async ({ llamar, almacen }) => {
  const resp = await llamar('POST', '/api/carga', {
    fuentes: [
      { fuente: 'CAN', contenido: '{json roto' },
      { fuente: 'CAT', contenido: '<registre_ongd><sin_cerrar></registre_ongd>' },
      { fuente: 'CV', contenido: 'col1,col2\n1,2\n' },
    ],
  });

  assert.equal(resp.status, 200);
  assert.deepEqual(resp.datos.resultados.map(r => r.estado), ['error_datos', 'error_datos', 'error_datos']);
  for (const r of resp.datos.resultados) {
    assert.ok(typeof r.mensaje === 'string' && r.mensaje.length > 0);
  }
  assert.equal(almacen.entidades.size, 0);
  assert.equal(resp.datos.estado.fuentes.length, 0);
}));

test('POST /api/carga devuelve error_wrapper cuando el Wrapper no es accesible o responde 500', async () => {
  // Wrapper roto que devuelve 500
  const wrapper500 = http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'ERROR_INTERNO', mensaje: 'Fallo simulado del wrapper.' }));
  });
  const puerto500 = await escuchar(wrapper500);

  // Puerto cerrado para provocar error de conexión
  const temporal = http.createServer();
  const puertoCerrado = await escuchar(temporal);
  await cerrar(temporal);

  try {
    await conEntorno(
      async ({ llamar, almacen }) => {
        const resp = await llamar('POST', '/api/carga', {
          fuentes: [
            { fuente: 'CAN', contenido: FIXTURE_CAN },
            { fuente: 'CV', contenido: FIXTURE_CV },
          ],
        });
        assert.equal(resp.status, 200);
        assert.deepEqual(resp.datos.resultados.map(r => r.estado), ['error_wrapper', 'error_wrapper']);
        assert.equal(almacen.entidades.size, 0);
      },
      {
        wrapperUrls: {
          CAN: `http://127.0.0.1:${puertoCerrado}/api/wrapper/can`,
          CAT: `http://127.0.0.1:${puertoCerrado}/api/wrapper/cat`,
          CV: `http://127.0.0.1:${puerto500}/api/wrapper/cv`,
        },
      },
    );
  } finally {
    await cerrar(wrapper500);
  }
});

test('DELETE /api/almacen exige X-Confirmar: borrar y permite recargar tras borrar', () => conEntorno(async ({ llamar }) => {
  const primera = await llamar('POST', '/api/carga', {
    fuentes: [{ fuente: 'CAT', contenido: FIXTURE_CAT }],
  });
  assert.equal(primera.datos.resultados[0].estado, 'cargada');

  const sinCabecera = await llamar('DELETE', '/api/almacen');
  assert.equal(sinCabecera.status, 400);
  assert.equal(sinCabecera.datos.error, 'CONFIRMACION_REQUERIDA');

  const borrado = await llamar('DELETE', '/api/almacen', undefined, { 'X-Confirmar': 'borrar' });
  assert.equal(borrado.status, 200);
  assert.equal(borrado.datos.borrado.entidades, 1);
  assert.equal(borrado.datos.estado.totales.entidades, 0);

  const recarga = await llamar('POST', '/api/carga', {
    fuentes: [{ fuente: 'CAT', contenido: FIXTURE_CAT }],
  });
  assert.equal(recarga.datos.resultados[0].estado, 'cargada');
  assert.equal(recarga.datos.estado.totales.entidades, 1);
}));

test('modo usarWrappers: false mantiene el fallback directo sin invocar los Wrappers HTTP', () => conEntorno(
  async ({ llamar, almacen }) => {
    const resp = await llamar('POST', '/api/carga', {
      fuentes: [
        { fuente: 'CV', contenido: FIXTURE_CV },
        { fuente: 'CAN', contenido: FIXTURE_CAN },
        { fuente: 'CAT', contenido: FIXTURE_CAT },
      ],
    });
    assert.equal(resp.status, 200);
    assert.deepEqual(resp.datos.resultados.map(r => r.estado), ['cargada', 'cargada', 'cargada']);
    assert.equal(almacen.entidades.size, 4);
  },
  {
    usarWrappers: false,
    wrapperUrls: {
      CAN: 'http://127.0.0.1:1/no-debe-llamarse',
      CAT: 'http://127.0.0.1:1/no-debe-llamarse',
      CV: 'http://127.0.0.1:1/no-debe-llamarse',
    },
  },
));

test('extractores CAN, CAT y CV producen el mismo resultado con Array de Wrapper y con texto crudo, y rechazan arrays vacíos', async () => {
  const canTexto = await extraerCAN(FIXTURE_CAN, { geocodificar: false });
  const canArray = await extraerCAN(convertirCAN(FIXTURE_CAN).registros, { geocodificar: false });
  assert.deepEqual(canArray.entidades, canTexto.entidades);
  await assert.rejects(() => extraerCAN([], { geocodificar: false }), /lista no vacía/i);

  const catTexto = await extraerCAT(FIXTURE_CAT, { geocodificar: false });
  const catArray = await extraerCAT(convertirCAT(FIXTURE_CAT).registros, { geocodificar: false });
  assert.deepEqual(catArray.entidades, catTexto.entidades);
  await assert.rejects(() => extraerCAT([], { geocodificar: false }), /vacía/i);

  const cvTexto = await extraerCV(FIXTURE_CV, { geocodificar: false });
  const cvArray = await extraerCV(convertirCV(FIXTURE_CV).registros, { geocodificar: false });
  assert.deepEqual(cvArray.entidades, cvTexto.entidades);
  await assert.rejects(() => extraerCV([], { geocodificar: false }), /vacía/i);
  await assert.rejects(() => extraerCV([{ id: '1' }], { geocodificar: false }), /Faltan columnas obligatorias/);
});

