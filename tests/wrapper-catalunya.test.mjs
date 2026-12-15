import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { crearServidor } from '../wrappers/catalunya/server.mjs';
import { convertirCAT, ErrorFormato } from '../wrappers/catalunya/wrapper.mjs';

const XML_REAL = fs.readFileSync(
  new URL('../data/input/Entitats_ONGD_pretty.xml', import.meta.url),
  'utf8'
);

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

test('POST /api/wrapper/cat convierte el XML real preservando valores crudos y ceros a la izquierda', () =>
  conServidor(async base => {
    const res = await fetch(`${base}/api/wrapper/cat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      body: XML_REAL,
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/i);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const datos = await res.json();
    assert.equal(datos.fuente, 'CAT');
    assert.equal(datos.formato_entrada, 'XML');
    assert.ok(datos.total > 0);
    assert.equal(datos.total, 12);
    assert.equal(datos.registros.length, datos.total);

    const entrepobles = datos.registros.find(r => r.n_mero_registre === '55');
    assert.ok(entrepobles, 'debe existir el registro 55');
    assert.equal(entrepobles.nom_de_l_entitat, 'AssociacióEntrepobles');
    assert.equal(entrepobles.codi_postal, '8018');
    assert.equal(entrepobles.web, 'http://wwwentrepoblesorg');

    const solidara = datos.registros.find(r => r.n_mero_registre === '86');
    assert.ok(solidara, 'debe existir el registro 86');
    assert.equal(solidara.codi_postal, '08003');
    assert.equal(typeof solidara.codi_postal, 'string');
    assert.equal(solidara.municipi, 'BARCELONA');
  })
);

test('POST /api/wrapper/cat acepta text/xml y text/plain además de BOM UTF-8', () =>
  conServidor(async base => {
    const xmlConBom = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<registre_ongd>
  <entitat>
    <n_mero_registre>1</n_mero_registre>
    <nom_de_l_entitat>EntitatUnica</nom_de_l_entitat>
    <codi_postal>08001</codi_postal>
  </entitat>
</registre_ongd>`;

    for (const tipo of ['text/xml', 'text/plain; charset=utf-8']) {
      const res = await fetch(`${base}/api/wrapper/cat`, {
        method: 'POST',
        headers: { 'Content-Type': tipo },
        body: xmlConBom,
      });
      assert.equal(res.status, 200);
      const datos = await res.json();
      assert.equal(datos.total, 1);
      assert.ok(Array.isArray(datos.registros));
      assert.equal(datos.registros[0].codi_postal, '08001');
    }
  })
);

test('XML válido con un solo <entitat> devuelve registros como array de longitud 1', () =>
  conServidor(async base => {
    const xmlUnico = `<?xml version="1.0" encoding="utf-8"?>
<registre_ongd>
  <entitat>
    <n_mero_registre>99</n_mero_registre>
    <nom_de_l_entitat>AssociacióProva</nom_de_l_entitat>
    <cif_entitat>G00000000</cif_entitat>
    <codi_postal>08003</codi_postal>
    <municipi>Barcelona</municipi>
  </entitat>
</registre_ongd>`;

    const res = await fetch(`${base}/api/wrapper/cat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml' },
      body: xmlUnico,
    });
    assert.equal(res.status, 200);
    const datos = await res.json();
    assert.equal(datos.fuente, 'CAT');
    assert.equal(datos.formato_entrada, 'XML');
    assert.equal(datos.total, 1);
    assert.ok(Array.isArray(datos.registros));
    assert.equal(datos.registros.length, 1);
    assert.equal(datos.registros[0].nom_de_l_entitat, 'AssociacióProva');
    assert.equal(datos.registros[0].codi_postal, '08003');
  })
);

test('GET /health, GET /openapi.json, GET /docs y OPTIONS responden correctamente', () =>
  conServidor(async base => {
    const resHealth = await fetch(`${base}/health`);
    assert.equal(resHealth.status, 200);
    assert.deepEqual(await resHealth.json(), {
      estado: 'ok',
      servicio: 'wrapper-catalunya',
      fuente: 'CAT',
      formato_entrada: 'XML',
    });

    const resOpenApi = await fetch(`${base}/openapi.json`);
    assert.equal(resOpenApi.status, 200);
    assert.match(resOpenApi.headers.get('content-type') ?? '', /^application\/json/i);
    const spec = await resOpenApi.json();
    assert.equal(spec.openapi, '3.0.3');
    assert.equal(spec.info.version, '1.0.0');
    assert.ok(spec.paths['/health']);
    assert.ok(spec.paths['/openapi.json']);
    assert.ok(spec.paths['/api/wrapper/cat']);
    assert.ok(spec.components.schemas.RegistroCatalunya);
    assert.ok(spec.components.schemas.RespuestaWrapperCAT);
    assert.ok(spec.components.schemas.RespuestaHealth);
    assert.ok(spec.components.schemas.ErrorRespuesta);

    const resDocs = await fetch(`${base}/docs`);
    assert.equal(resDocs.status, 200);
    assert.match(resDocs.headers.get('content-type') ?? '', /^text\/html/i);
    const html = await resDocs.text();
    assert.match(html, /swagger-ui/i);
    assert.match(html, /\/openapi\.json/);

    const resOptions = await fetch(`${base}/api/wrapper/cat`, { method: 'OPTIONS' });
    assert.equal(resOptions.status, 204);
    assert.equal(resOptions.headers.get('access-control-allow-origin'), '*');
    assert.match(resOptions.headers.get('access-control-allow-methods') ?? '', /POST/);
  })
);

test('Errores 400: cuerpo vacío, XML malformado y estructura inválida', () =>
  conServidor(async base => {
    const casos = [
      {
        nombre: 'cuerpo vacío',
        body: '   ',
        codigo: 'CONTENIDO_VACIO',
      },
      {
        nombre: 'XML malformado / etiqueta sin cerrar',
        body: '<registre_ongd><entitat><nom_de_l_entitat>SinCerrar</registre_ongd>',
        codigo: 'FORMATO_INVALIDO',
      },
      {
        nombre: 'XML válido sin <registre_ongd>',
        body: '<otra_raiz><entitat><nom_de_l_entitat>X</nom_de_l_entitat></entitat></otra_raiz>',
        codigo: 'ESTRUCTURA_INVALIDA',
      },
      {
        nombre: 'XML válido con <registre_ongd> pero sin <entitat>',
        body: '<registre_ongd><otro>123</otro></registre_ongd>',
        codigo: 'ESTRUCTURA_INVALIDA',
      },
      {
        nombre: 'XML con <entitat> sin campos esperados',
        body: '<registre_ongd><entitat><desconocido>1</desconocido></entitat></registre_ongd>',
        codigo: 'ESTRUCTURA_INVALIDA',
      },
    ];

    for (const caso of casos) {
      const res = await fetch(`${base}/api/wrapper/cat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: caso.body,
      });
      assert.equal(res.status, 400, `caso "${caso.nombre}" debe devolver 400`);
      const datos = await res.json();
      assert.equal(datos.error, caso.codigo, `caso "${caso.nombre}" debe devolver ${caso.codigo}`);
      assert.equal(typeof datos.mensaje, 'string');
    }
  })
);

test('Error 415 cuando Content-Type no es XML ni texto plano', () =>
  conServidor(async base => {
    const res = await fetch(`${base}/api/wrapper/cat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xml: XML_REAL }),
    });
    assert.equal(res.status, 415);
    const datos = await res.json();
    assert.equal(datos.error, 'CONTENT_TYPE_NO_VALIDO');
  })
);

test('Error 413 cuando el payload supera maxBytes', () =>
  conServidor(
    async base => {
      const res = await fetch(`${base}/api/wrapper/cat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: XML_REAL,
      });
      assert.equal(res.status, 413);
      const datos = await res.json();
      assert.equal(datos.error, 'PAYLOAD_DEMASIADO_GRANDE');
    },
    { maxBytes: 128 }
  )
);

test('Errores 405 (método no permitido) y 404 (ruta inexistente)', () =>
  conServidor(async base => {
    const res405Wrapper = await fetch(`${base}/api/wrapper/cat`, { method: 'GET' });
    assert.equal(res405Wrapper.status, 405);
    assert.equal((await res405Wrapper.json()).error, 'METODO_NO_PERMITIDO');

    const res405Health = await fetch(`${base}/health`, { method: 'POST' });
    assert.equal(res405Health.status, 405);
    assert.equal((await res405Health.json()).error, 'METODO_NO_PERMITIDO');

    const res404 = await fetch(`${base}/ruta/desconocida`);
    assert.equal(res404.status, 404);
    assert.equal((await res404.json()).error, 'NO_ENCONTRADO');
  })
);

test('convertirCAT acepta Buffer y lanza ErrorFormato en entradas inválidas', () => {
  const resultado = convertirCAT(Buffer.from(XML_REAL, 'utf8'));
  assert.equal(resultado.fuente, 'CAT');
  assert.equal(resultado.total, 12);

  assert.throws(
    () => convertirCAT(''),
    err => err instanceof ErrorFormato && err.codigo === 'CONTENIDO_VACIO'
  );
});
