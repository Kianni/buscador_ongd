import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extraerCAN } from '../scripts/canarias/extractor.mjs';
import { crearGeocodificador, mismoMunicipio, coordenadasValidas } from '../scripts/canarias/geocodificador.mjs';
import { problemasDeEntidad } from '../api/validar.mjs';

const filaBase = {
  nif: 'G00000001',
  denominacion: 'Asociación de Prueba',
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
  telefono_1: '_U',
  telefono_2: '_U',
  pagina_web: '_U',
  area_id: '03',
  area_nombre: 'Discapacidad',
  subarea_id: '_U',
  subarea_nombre: '_U',
};

const contenidoDe = (...filas) => JSON.stringify(filas.length ? filas : [filaBase]);

const cartoPorDefecto = {
  postalCode: '35011',
  provinceCode: '35',
  province: 'Las Palmas',
  muni: 'Las Palmas de Gran Canaria',
  address: 'ESCALERITAS',
  portalNumber: '33',
};

function crearStub({
  coordenadas = { latitud: 28.1235, longitud: -15.4363, consulta: 'Calle Mayor 10, Palmas de Gran Canaria (Las), Las Palmas, España' },
  carto = cartoPorDefecto,
  altitud = 62,
  buscarCoordenadas,
} = {}) {
  const buscar = buscarCoordenadas ?? (async () => coordenadas);
  const fetchFn = async url => {
    if (url.startsWith('https://www.cartociudad.es')) {
      return new Response(JSON.stringify(carto), { status: 200 });
    }
    if (url.startsWith('https://api.open-meteo.com')) {
      return new Response(JSON.stringify({ elevation: [altitud] }), { status: 200 });
    }
    throw new Error(`URL inesperada: ${url}`);
  };
  return { buscar, fetchFn };
}

async function extraerConStub(opciones = {}, filas) {
  const { buscar, fetchFn } = crearStub(opciones);
  const geocodificador = await crearGeocodificador({ buscarCoordenadas: buscar, fetchFn, rutaCache: null });
  return extraerCAN(contenidoDe(...(filas ?? [])), { geocodificar: true, geocodificador });
}

test('la geolocalización resuelve código postal, coordenadas y altitud sin dejar nulos', async () => {
  const { entidades, informe } = await extraerConStub();

  assert.equal(entidades.length, 1);
  const entidad = entidades[0];
  assert.equal(entidad.codigo_postal, '35011');
  assert.equal(entidad.latitud, 28.1235);
  assert.equal(entidad.longitud, -15.4363);
  assert.equal(entidad.altitud, 62);
  assert.deepEqual(informe.rechazados, []);
  assert.equal(informe.resumen.geolocalizadas, 1);
  assert.equal(informe.sin_dato_en_origen.codigo_postal, 0);
  assert.equal(informe.sin_dato_en_origen.longitud_latitud, 0);
  assert.equal(informe.sin_dato_en_origen.altitud, 0);
  assert.equal(informe.geolocalizacion[0].estado, 'ok');
  assert.ok(informe.geolocalizacion[0].consulta.includes('Palmas de Gran Canaria'));
  assert.deepEqual(
    informe.reparados.filter(r => ['codigo_postal', 'latitud', 'longitud', 'altitud'].includes(r.campo)).map(r => r.campo),
    ['codigo_postal', 'latitud', 'longitud', 'altitud'],
  );
});

test('sin equivalencia de área aprobada la fila se rechaza antes de buscar', async () => {
  const fila = { ...filaBase, area_nombre: 'Centros Ocupacionales' };
  const { entidades, informe } = await extraerConStub({}, [fila]);

  assert.equal(entidades.length, 0);
  assert.equal(informe.geolocalizacion.length, 0);
  assert.match(informe.rechazados[0].motivo, /Área sin equivalencia aprobada/);
});

test('sin coordenadas del portal la entidad se rechaza con motivo trazable', async () => {
  const { entidades, informe } = await extraerConStub({
    coordenadas: { latitud: null, longitud: null, motivo: 'El portal no devolvió resultados.' },
  });

  assert.equal(entidades.length, 0);
  assert.equal(informe.resumen.rechazados, 1);
  assert.match(informe.rechazados[0].motivo, /no devolvió resultados/);
  assert.equal(informe.geolocalizacion[0].estado, 'sin_resultado');
});

test('un error o timeout de Selenium se registra como rechazo, no como excepción', async () => {
  const { entidades, informe } = await extraerConStub({
    buscarCoordenadas: async () => { throw new Error('timeout de Selenium'); },
  });

  assert.equal(entidades.length, 0);
  assert.equal(informe.rechazados[0].categoria, 'servicio_externo');
  assert.match(informe.rechazados[0].motivo, /Error de Selenium: timeout/);
});

test('un resultado de otra provincia o municipio se rechaza', async () => {
  const otraProvincia = await extraerConStub({
    carto: { ...cartoPorDefecto, provinceCode: '38', province: 'Santa Cruz de Tenerife' },
  });
  assert.equal(otraProvincia.entidades.length, 0);
  assert.match(otraProvincia.informe.rechazados[0].motivo, /provincia/);

  const otroMunicipio = await extraerConStub({
    carto: { ...cartoPorDefecto, muni: 'Telde' },
  });
  assert.equal(otroMunicipio.entidades.length, 0);
  assert.match(otroMunicipio.informe.rechazados[0].motivo, /municipio/);
});

test('una altitud no válida se rechaza', async () => {
  const { entidades, informe } = await extraerConStub({ altitud: null });

  assert.equal(entidades.length, 0);
  assert.match(informe.rechazados[0].motivo, /altitud válida/);
});

test('la caché evita repetir la búsqueda en ejecuciones posteriores', async () => {
  const raiz = mkdtempSync(path.join(tmpdir(), 'can-geo-'));
  const rutaCache = path.join(raiz, 'cache.json');
  try {
    const primero = crearStub();
    const geocodificadorUno = await crearGeocodificador({
      buscarCoordenadas: primero.buscar, fetchFn: primero.fetchFn, rutaCache,
    });
    await extraerCAN(contenidoDe(), { geocodificar: true, geocodificador: geocodificadorUno });
    await geocodificadorUno.cerrar();
    assert.ok(readFileSync(rutaCache, 'utf8').includes('35011'));

    const segundo = crearStub({ buscarCoordenadas: async () => { throw new Error('no debería buscar'); } });
    const geocodificadorDos = await crearGeocodificador({
      buscarCoordenadas: segundo.buscar, fetchFn: segundo.fetchFn, rutaCache,
    });
    const { entidades, informe } = await extraerCAN(contenidoDe(), {
      geocodificar: true, geocodificador: geocodificadorDos,
    });
    await geocodificadorDos.cerrar();
    assert.equal(entidades[0].codigo_postal, '35011');
    assert.equal(informe.geolocalizacion[0].desdeCache, true);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('modo estricto sin caché rechaza todas las entidades', async () => {
  const raiz = mkdtempSync(path.join(tmpdir(), 'can-geo-'));
  const rutaCache = path.join(raiz, 'cache.json');
  try {
    const { entidades, informe } = await extraerCAN(contenidoDe(), {
      exigirGeolocalizacion: true, rutaCache,
    });
    assert.equal(entidades.length, 0);
    assert.match(informe.rechazados[0].motivo, /Sin geolocalización en caché/);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('normalización de municipios y validación de coordenadas canarias', () => {
  assert.equal(mismoMunicipio('Palmas de Gran Canaria (Las)', 'Las Palmas de Gran Canaria'), true);
  assert.equal(mismoMunicipio('Palmas de Gran Canaria (Las)', 'Telde'), false);
  assert.equal(coordenadasValidas(28.1235, -15.4363), true);
  assert.equal(coordenadasValidas(40.4168, -3.7038), false);
  assert.equal(coordenadasValidas(Number.NaN, -15.4), false);
});

test('el validador del esquema acepta altitud válida y rechaza valores fuera de rango', () => {
  const entidad = {
    cod_entidad: 'CAN:1', nombre: 'X', ambito: 'DISCAPACIDAD', direccion: null,
    codigo_postal: '35011', longitud: -15.4363, latitud: 28.1235, altitud: 62,
    descripcion: null, contacto: null, url: null,
    en_localidad: {
      codigo: '35016', nombre: 'Las Palmas de Gran Canaria',
      en_provincia: { codigo: '35', nombre: 'Las Palmas' },
    },
  };
  assert.deepEqual(problemasDeEntidad(entidad, 'CAN'), []);
  assert.ok(problemasDeEntidad({ ...entidad, altitud: 20000 }, 'CAN').some(p => /altitud/.test(p)));
});
