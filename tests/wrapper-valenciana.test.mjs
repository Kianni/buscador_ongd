import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { crearServidor } from '../wrappers/valenciana/server.mjs';
import { COLUMNAS_OBLIGATORIAS, convertirCV, ErrorFormato, parseCsv } from '../wrappers/valenciana/wrapper.mjs';

const CSV_REAL = fs.readFileSync(new URL('../data/input/entidades_CV.csv', import.meta.url), 'utf8');
const CABECERA_MINIMA = COLUMNAS_OBLIGATORIAS.join(',');
const FILA_MINIMA = [
  'POINT (714093 4317869)',
  '1',
  'TIPO',
  'Centro Ejemplo',
  'Calle Mayor, 1',
  '03065',
  'Alacant/Alicante',
  'Elx',
  'PERSONAS MAYORES',
  'info@ejemplo.es',
  '965000000',
  '714093',
  '4317869',
].map(v => (v.includes(',') ? `"${v}"` : v)).join(',');

async function conServidor(prueba, opciones = {}) {
  const servidor = crearServidor(opciones);
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  const { port } = servidor.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await prueba(base);
  } finally {
    await new Promise(resolve => servidor.close(resolve));
  }
}

test('POST /api/wrapper/cv convierte data/input/entidades_CV.csv preservando valores crudos', () => conServidor(async base => {
  const res = await fetch(`${base}/api/wrapper/cv`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: CSV_REAL,
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');

  const datos = await res.json();
  assert.equal(datos.fuente, 'CV');
  assert.equal(datos.formato_entrada, 'CSV');
  assert.equal(datos.total, 12);
  assert.equal(datos.registros.length, 12);

  // Preservación de comillas escapadas
  const belcaire = datos.registros.find(r => r.id === '1368');
  assert.ok(belcaire);
  assert.equal(belcaire.nombre, 'CENTRO OCUPACIONAL "BELCAIRE"');

  // Preservación de POINT (0 0) sin convertir ni filtrar
  const puntoCero = datos.registros.find(r => r.id === '1560');
  assert.ok(puntoCero);
  assert.equal(puntoCero.WKT, 'POINT (0 0)');
  assert.equal(puntoCero.x_25830, '0');
  assert.equal(puntoCero.y_25830, '0');

  // Preservación de email zero@gva.es sin limpiar
  const orihuela = datos.registros.find(r => r.id === '348');
  assert.ok(orihuela);
  assert.equal(orihuela.email, 'zero@gva.es');
  assert.equal(orihuela.nombre, '');

  // Preservación de duplicados sin eliminar
  const solimar = datos.registros.filter(r => r.id === '707');
  assert.equal(solimar.length, 2);
  const afdem = datos.registros.filter(r => r.id === '1160');
  assert.equal(afdem.length, 2);

  // Preservación de cod_ine_mun como string con cero inicial
  const elche = datos.registros.find(r => r.id === '1585');
  assert.ok(elche);
  assert.equal(typeof elche.cod_ine_mun, 'string');
  assert.equal(elche.cod_ine_mun, '03065');
}));

test('POST /api/wrapper/cv acepta text/plain, BOM UTF-8, CRLF y saltos de línea dentro de campos entrecomillados', () => conServidor(async base => {
  const csvConExtras = `\uFEFF${CABECERA_MINIMA}\r\nPOINT (714093 4317869),42,TIPO,"Centro\r\nMultilínea ""A""","Calle 1, 2",03065,Alacant/Alicante,Elx,PERSONAS MAYORES,a@b.es,965000001,714093,4317869\r\n`;
  const res = await fetch(`${base}/api/wrapper/cv`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: csvConExtras,
  });

  assert.equal(res.status, 200);
  const datos = await res.json();
  assert.equal(datos.total, 1);
  assert.equal(datos.registros[0].nombre, 'Centro\r\nMultilínea "A"');
  assert.equal(datos.registros[0].domici, 'Calle 1, 2');
}));

test('GET /health devuelve estado ok y metadatos del servicio', () => conServidor(async base => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await res.json(), {
    estado: 'ok',
    servicio: 'wrapper-valenciana',
    fuente: 'CV',
    formato_entrada: 'CSV',
  });
}));

test('GET /openapi.json devuelve especificación OpenAPI 3.0.3 válida con paths y schemas', () => conServidor(async base => {
  const res = await fetch(`${base}/openapi.json`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');

  const doc = await res.json();
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.version, '1.0.0');
  assert.ok(doc.info.title);
  assert.ok(Array.isArray(doc.servers) && doc.servers.length > 0);
  assert.ok(doc.paths['/health']?.get);
  assert.ok(doc.paths['/openapi.json']?.get);
  assert.ok(doc.paths['/api/wrapper/cv']?.post);
  assert.ok(doc.components?.schemas?.RegistroValenciana);
  assert.ok(doc.components?.schemas?.RespuestaWrapperCV);
  assert.ok(doc.components?.schemas?.RespuestaHealth);
  assert.ok(doc.components?.schemas?.ErrorRespuesta);
}));

test('GET /docs devuelve página HTML de Swagger UI apuntando a /openapi.json', () => conServidor(async base => {
  const res = await fetch(`${base}/docs`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await res.text();
  assert.match(html, /SwaggerUIBundle/);
  assert.match(html, /\/openapi\.json/);
}));

test('OPTIONS devuelve 204 con cabeceras CORS', () => conServidor(async base => {
  const res = await fetch(`${base}/api/wrapper/cv`, { method: 'OPTIONS' });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/);
}));

test('errores 400: contenido vacío, comillas sin cerrar, solo cabecera, columnas faltantes y fila mal formada', () => conServidor(async base => {
  const enviar = body => fetch(`${base}/api/wrapper/cv`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv' },
    body,
  });

  // Cuerpo vacío
  const vacio = await enviar('   \n  ');
  assert.equal(vacio.status, 400);
  assert.equal((await vacio.json()).error, 'CONTENIDO_VACIO');

  // Comillas sin cerrar
  const comillas = await enviar(`${CABECERA_MINIMA}\nPOINT (1 2),1,TIPO,"sin cerrar,dom,03065,Alicante,Elx,SEC,a@b.es,965000000,1,2`);
  assert.equal(comillas.status, 400);
  assert.equal((await comillas.json()).error, 'FORMATO_INVALIDO');

  // Solo cabecera sin filas
  const soloCabecera = await enviar(`${CABECERA_MINIMA}\n`);
  assert.equal(soloCabecera.status, 400);
  assert.equal((await soloCabecera.json()).error, 'ESTRUCTURA_INVALIDA');

  // Columnas obligatorias faltantes
  const sinColumnas = await enviar('WKT,id,nombre\nPOINT (1 2),1,Centro');
  assert.equal(sinColumnas.status, 400);
  const errFaltantes = await sinColumnas.json();
  assert.equal(errFaltantes.error, 'ESTRUCTURA_INVALIDA');
  assert.ok(Array.isArray(errFaltantes.detalles?.columnas_faltantes));
  assert.ok(errFaltantes.detalles.columnas_faltantes.includes('x_25830'));

  // Fila con número incorrecto de columnas
  const filaIncompleta = await enviar(`${CABECERA_MINIMA}\n${FILA_MINIMA}\nPOINT (1 2),2,SOLO_TRES`);
  assert.equal(filaIncompleta.status, 400);
  const errFila = await filaIncompleta.json();
  assert.equal(errFila.error, 'FORMATO_INVALIDO');
  assert.equal(errFila.detalles?.fila, 3);
  assert.equal(errFila.detalles?.esperadas, COLUMNAS_OBLIGATORIAS.length);
  assert.equal(errFila.detalles?.recibidas, 3);

  // Cabecera con columna duplicada
  const duplicada = await enviar(`${CABECERA_MINIMA},id\n${FILA_MINIMA},99`);
  assert.equal(duplicada.status, 400);
  assert.equal((await duplicada.json()).error, 'ESTRUCTURA_INVALIDA');

  // Cabecera con columna vacía
  const cabeceraVacia = await enviar(`${CABECERA_MINIMA},\n${FILA_MINIMA},extra`);
  assert.equal(cabeceraVacia.status, 400);
  assert.equal((await cabeceraVacia.json()).error, 'ESTRUCTURA_INVALIDA');
}));

test('error 415 cuando Content-Type no es text/csv ni text/plain', () => conServidor(async base => {
  const res = await fetch(`${base}/api/wrapper/cv`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ datos: CSV_REAL }),
  });
  assert.equal(res.status, 415);
  assert.equal((await res.json()).error, 'CONTENT_TYPE_NO_VALIDO');
}));

test('error 413 cuando el payload supera maxBytes', () => conServidor(async base => {
  const res = await fetch(`${base}/api/wrapper/cv`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv' },
    body: CSV_REAL,
  });
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error, 'PAYLOAD_DEMASIADO_GRANDE');
}, { maxBytes: 128 }));

test('errores 405 método no permitido y 404 ruta inexistente', () => conServidor(async base => {
  const getCv = await fetch(`${base}/api/wrapper/cv`, { method: 'GET' });
  assert.equal(getCv.status, 405);
  assert.equal((await getCv.json()).error, 'METODO_NO_PERMITIDO');

  const postHealth = await fetch(`${base}/health`, { method: 'POST' });
  assert.equal(postHealth.status, 405);
  assert.equal((await postHealth.json()).error, 'METODO_NO_PERMITIDO');

  const noExiste = await fetch(`${base}/ruta-inexistente`);
  assert.equal(noExiste.status, 404);
  assert.equal((await noExiste.json()).error, 'NO_ENCONTRADO');
}));

test('wrapper.mjs acepta Buffer directamente y parseCsv lanza ErrorFormato con comillas abiertas', () => {
  const resultado = convertirCV(Buffer.from(CSV_REAL, 'utf8'));
  assert.equal(resultado.fuente, 'CV');
  assert.equal(resultado.total, 12);

  assert.throws(
    () => parseCsv('a,b\n"abierto,2'),
    err => err instanceof ErrorFormato && err.codigo === 'FORMATO_INVALIDO'
  );
});
