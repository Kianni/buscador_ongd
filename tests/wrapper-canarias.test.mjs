import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { convertirCAN, ErrorFormato } from '../wrappers/canarias/wrapper.mjs';
import { crearServidor } from '../wrappers/canarias/server.mjs';

const RUTA_DATOS_CAN = new URL('../data/input/datos-abiertos-csv-segundo-trimestre26.json', import.meta.url);
const CONTENIDO_REAL = fs.readFileSync(RUTA_DATOS_CAN, 'utf8');

async function conServidor(prueba, opciones = {}) {
  const servidor = crearServidor(opciones);
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${servidor.address().port}`;
  try {
    await prueba(base);
  } finally {
    await new Promise(resolve => servidor.close(resolve));
  }
}

test('convertirCAN acepta Buffer y elimina BOM UTF-8 preservando valores crudos', () => {
  const bufferConBom = Buffer.from(`\uFEFF${CONTENIDO_REAL}`, 'utf8');
  const resultado = convertirCAN(bufferConBom);

  assert.equal(resultado.fuente, 'CAN');
  assert.equal(resultado.formato_entrada, 'JSON');
  assert.equal(resultado.total, 12);
  assert.equal(resultado.registros.length, 12);
  assert.equal(resultado.registros[0].direccion_complemento, '_U');
  assert.equal(resultado.registros[0].telefono_2, '_U');
  assert.equal(resultado.registros[3].direccion_complemento, ' 11');
  assert.equal(resultado.registros[3].pagina_web, 'www. raizdelpueblo.org');
});

test('POST /api/wrapper/can convierte el archivo real de Canarias preservando los datos crudos', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/api/wrapper/can`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: CONTENIDO_REAL,
  });

  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(respuesta.headers.get('cache-control'), 'no-store');
  assert.equal(respuesta.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(respuesta.headers.get('access-control-allow-origin'), '*');
  assert.equal(respuesta.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(respuesta.headers.get('access-control-allow-headers'), 'Content-Type');

  const datos = await respuesta.json();
  const esperados = JSON.parse(CONTENIDO_REAL);

  assert.equal(datos.fuente, 'CAN');
  assert.equal(datos.formato_entrada, 'JSON');
  assert.ok(datos.total > 0);
  assert.equal(datos.total, esperados.length);
  assert.deepEqual(datos.registros, esperados);

  // Verifica explícitamente que no se aplican reglas de negocio
  assert.equal(datos.registros[0].direccion_complemento, '_U');
  assert.equal(datos.registros[0].direccion_municipio_nombre, 'Palmas de Gran Canaria (Las)');
  assert.equal(datos.registros[0].telefono_1, '(34)928339080');
  assert.equal(datos.registros[3].direccion_provincia_id, '_U');
  assert.equal(datos.registros[5].denominacion, '');
  assert.equal(datos.registros[9].direccion_provincia_id, '99');
  assert.equal(datos.registros[9].direccion_provincia_nombre, 'Desconocida');
  // Los duplicados por numero_registro se conservan intactos
  const mesumaria = datos.registros.filter(r => r.numero_registro === 'ERE2017CA00013');
  assert.equal(mesumaria.length, 2);
}));

test('POST /api/wrapper/can acepta Content-Type text/plain', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/api/wrapper/can`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: CONTENIDO_REAL,
  });

  assert.equal(respuesta.status, 200);
  const datos = await respuesta.json();
  assert.equal(datos.fuente, 'CAN');
  assert.equal(datos.formato_entrada, 'JSON');
  assert.equal(datos.total, 12);
}));

test('GET /health devuelve el estado y metadatos del servicio', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/health`);

  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await respuesta.json(), {
    estado: 'ok',
    servicio: 'wrapper-canarias',
    fuente: 'CAN',
    formato_entrada: 'JSON',
  });
}));

test('GET /openapi.json sirve una especificación OpenAPI 3.0.3 válida con los paths y esquemas esperados', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/openapi.json`);

  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('content-type'), 'application/json; charset=utf-8');

  const spec = await respuesta.json();
  assert.equal(spec.openapi, '3.0.3');
  assert.equal(spec.info.version, '1.0.0');
  assert.ok(spec.info.title);
  assert.ok(spec.info.description);
  assert.equal(spec.servers[0].url, 'http://127.0.0.1:3002');
  assert.ok(spec.paths['/health']?.get);
  assert.ok(spec.paths['/openapi.json']?.get);
  assert.ok(spec.paths['/api/wrapper/can']?.post);
  assert.ok(spec.components?.schemas?.RegistroCanarias);
  assert.ok(spec.components?.schemas?.RespuestaWrapperCAN);
  assert.ok(spec.components?.schemas?.RespuestaHealth);
  assert.ok(spec.components?.schemas?.ErrorRespuesta);

  const respuestasPost = spec.paths['/api/wrapper/can'].post.responses;
  for (const codigo of ['200', '400', '405', '413', '415', '500']) {
    assert.ok(respuestasPost[codigo], `Falta la respuesta ${codigo} en /api/wrapper/can`);
  }
}));

test('GET /docs devuelve HTML con Swagger UI apuntando a /openapi.json', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/docs`);

  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('content-type'), 'text/html; charset=utf-8');

  const html = await respuesta.text();
  assert.match(html, /SwaggerUIBundle/);
  assert.match(html, /\/openapi\.json/);
}));

test('OPTIONS responde 204 con cabeceras CORS', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/api/wrapper/can`, { method: 'OPTIONS' });

  assert.equal(respuesta.status, 204);
  assert.equal(respuesta.headers.get('access-control-allow-origin'), '*');
  assert.equal(respuesta.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(respuesta.headers.get('access-control-allow-headers'), 'Content-Type');
}));

test('POST /api/wrapper/can devuelve 400 para cuerpo vacío', () => conServidor(async base => {
  for (const cuerpo of ['', '   \n\t  ']) {
    const respuesta = await fetch(`${base}/api/wrapper/can`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: cuerpo,
    });
    assert.equal(respuesta.status, 400);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'CONTENIDO_VACIO');
    assert.ok(datos.mensaje);
  }
}));

test('POST /api/wrapper/can devuelve 400 para JSON malformado', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/api/wrapper/can`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '[{"nif": "R3500084C",',
  });

  assert.equal(respuesta.status, 400);
  const datos = await respuesta.json();
  assert.equal(datos.error, 'FORMATO_INVALIDO');
  assert.ok(datos.mensaje);
}));

test('POST /api/wrapper/can devuelve 400 cuando la raíz no es un array o el array está vacío', () => conServidor(async base => {
  for (const cuerpo of ['{"numero_registro":"ERE1"}', '"texto"', '123', 'null', '[]']) {
    const respuesta = await fetch(`${base}/api/wrapper/can`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: cuerpo,
    });
    assert.equal(respuesta.status, 400);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'ESTRUCTURA_INVALIDA');
  }
}));

test('POST /api/wrapper/can devuelve 400 para elementos no-objeto o sin claves del esquema canario', () => conServidor(async base => {
  const casosInvalidos = [
    { cuerpo: '[null]', indiceEsperado: 0 },
    { cuerpo: '[["a"]]', indiceEsperado: 0 },
    { cuerpo: '[42]', indiceEsperado: 0 },
    { cuerpo: '[{"nif":"R3500084C"}, "invalido"]', indiceEsperado: 1 },
    { cuerpo: '[{}]', indiceEsperado: 0 },
    { cuerpo: '[{"otro_campo":"valor"}]', indiceEsperado: 0 },
    { cuerpo: '[{"numero_registro":"ERE1"}, {"foo":"bar"}]', indiceEsperado: 1 },
  ];

  for (const { cuerpo, indiceEsperado } of casosInvalidos) {
    const respuesta = await fetch(`${base}/api/wrapper/can`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: cuerpo,
    });
    assert.equal(respuesta.status, 400);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'ESTRUCTURA_INVALIDA');
    assert.equal(datos.detalles?.indice, indiceEsperado);
  }
}));

test('POST /api/wrapper/can devuelve 415 si Content-Type no es JSON ni texto plano', () => conServidor(async base => {
  for (const tipo of ['application/xml', 'text/csv', 'application/octet-stream']) {
    const respuesta = await fetch(`${base}/api/wrapper/can`, {
      method: 'POST',
      headers: { 'Content-Type': tipo },
      body: '[{"nif":"R3500084C"}]',
    });
    assert.equal(respuesta.status, 415);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'CONTENT_TYPE_NO_VALIDO');
  }

  // Verifica también ausencia real de cabecera Content-Type (fetch añade text/plain automáticamente a strings)
  const sinCabecera = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/wrapper/can`, { method: 'POST' }, res => {
      const trozos = [];
      res.on('data', t => trozos.push(t));
      res.on('end', () => resolve({
        status: res.statusCode,
        datos: JSON.parse(Buffer.concat(trozos).toString('utf8')),
      }));
    });
    req.on('error', reject);
    req.end('[{"nif":"R3500084C"}]');
  });
  assert.equal(sinCabecera.status, 415);
  assert.equal(sinCabecera.datos.error, 'CONTENT_TYPE_NO_VALIDO');
}));

test('POST /api/wrapper/can devuelve 413 cuando el payload supera maxBytes', () => conServidor(async base => {
  const respuesta = await fetch(`${base}/api/wrapper/can`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: CONTENIDO_REAL,
  });

  assert.equal(respuesta.status, 413);
  const datos = await respuesta.json();
  assert.equal(datos.error, 'PAYLOAD_DEMASIADO_GRANDE');
}, { maxBytes: 100 }));

test('devuelve 405 para métodos no permitidos en rutas existentes', () => conServidor(async base => {
  const casos = [
    ['GET', '/api/wrapper/can'],
    ['DELETE', '/api/wrapper/can'],
    ['POST', '/health'],
    ['PUT', '/openapi.json'],
    ['POST', '/docs'],
  ];

  for (const [metodo, ruta] of casos) {
    const respuesta = await fetch(`${base}${ruta}`, { method: metodo });
    assert.equal(respuesta.status, 405, `Esperado 405 en ${metodo} ${ruta}`);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'METODO_NO_PERMITIDO');
  }
}));

test('devuelve 404 para rutas inexistentes', () => conServidor(async base => {
  for (const [metodo, ruta] of [['GET', '/no-existe'], ['POST', '/api/wrapper/otro']]) {
    const respuesta = await fetch(`${base}${ruta}`, { method: metodo });
    assert.equal(respuesta.status, 404);
    const datos = await respuesta.json();
    assert.equal(datos.error, 'NO_ENCONTRADO');
  }
}));

test('ErrorFormato conserva codigo y detalles opcionales', () => {
  const sinDetalles = new ErrorFormato('CONTENIDO_VACIO', 'Vacío');
  assert.equal(sinDetalles.codigo, 'CONTENIDO_VACIO');
  assert.equal('detalles' in sinDetalles, false);

  const conDetalles = new ErrorFormato('ESTRUCTURA_INVALIDA', 'Error', { indice: 2 });
  assert.equal(conDetalles.codigo, 'ESTRUCTURA_INVALIDA');
  assert.deepEqual(conDetalles.detalles, { indice: 2 });
});
