import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extraerCV } from '../scripts/valenciana/extractor.mjs';
import {
  coordenadasValidasCV,
  crearGeocodificador,
  distanciaMetros,
  mismoMunicipio,
} from '../scripts/canarias/geocodificador.mjs';

const CABECERA = 'WKT,id,ni_centro,tipo_centro,nombre,max,entidad,domici,leyenda,cod_ine_mun,provincia,comarca,municipio,sector,clasificacion,pobtotal,email,telefono,f_resolu,x_25830,y_25830';

const FILA_BASE = 'POINT (724558 4371330),1491,11119,VIVIENDAS TUTELADAS,Accem València,4,ACCEM,"C/ Cuenca, 89",Entidad Privada,46250,València/Valencia,València,València,PERSONAS MAYORES,PERSONAS MAYORES,790201,agomezc@accem.es,963496977,2022-07-15 00:00:00,724558,4371330';

const csvDe = (...filas) => [CABECERA, ...(filas.length ? filas : [FILA_BASE])].join('\n') + '\n';

const cartoPorDefecto = {
  postalCode: '46007',
  provinceCode: '46',
  province: 'Valencia',
  muni: 'Valencia',
  address: 'CUENCA',
  portalNumber: '89',
};

function crearStub({
  coordenadas = { latitud: 39.462275, longitud: -0.389809, consulta: 'C/ Cuenca, 89, València, València, España' },
  carto = cartoPorDefecto,
  altitud = 18,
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
  const geocodificador = await crearGeocodificador({
    buscarCoordenadas: buscar,
    fetchFn,
    rutaCache: null,
    validarCoordenadas: coordenadasValidasCV,
    comandoCache: 'node scripts/valenciana/extractor.mjs --geocodificar',
  });
  return extraerCV(csvDe(...(filas ?? [])), { geocodificar: true, geocodificador });
}

test('éxito: resuelve ámbito, código postal y altitud y admite municipios bilingües', async () => {
  const filaBilingue = 'POINT (746686 4267729),911,3278,RESIDENCIAS,Residencia Costa Blanca,185,BALLESOL,CALLE TRAMONTANA 2,Entidad Privada,03139,Alacant/Alicante,la Marina Baixa,la Vila Joiosa/Villajoyosa,PERSONAS MAYORES,PERSONAS MAYORES,33580,a@b.es,965857671,2010-03-22 00:00:00,746686,4267729';
  const { entidades, informe } = await extraerConStub({
    coordenadas: { latitud: 38.5105, longitud: -0.2335, consulta: 'CALLE TRAMONTANA 2, la Vila Joiosa, Alacant, España' },
    carto: { postalCode: '03570', provinceCode: '03', province: 'Alicante', muni: 'Villajoyosa', address: 'TRAMONTANA', portalNumber: '2' },
    altitud: 24,
  }, [filaBilingue]);

  assert.equal(entidades.length, 1);
  assert.equal(entidades[0].ambito, 'MAYORES');
  assert.equal(entidades[0].codigo_postal, '03570');
  assert.equal(entidades[0].altitud, 24);
  assert.equal(informe.resumen.geolocalizadas, 1);
  assert.equal(informe.rechazados.length, 0);
  assert.equal(informe.geolocalizacion[0].estado, 'ok');
});

test('sector sin mapping o vacío se rechaza antes de geolocalizar', async () => {
  const filaDesconocido = FILA_BASE.replace('PERSONAS MAYORES,PERSONAS MAYORES', 'SECTOR DESCONOCIDO,SECTOR DESCONOCIDO');
  const filaVacio = FILA_BASE.replace(',1491,', ',1492,').replace('PERSONAS MAYORES,PERSONAS MAYORES', ',');
  const { entidades, informe } = await extraerConStub({}, [filaDesconocido, filaVacio]);

  assert.equal(entidades.length, 0);
  assert.equal(informe.geolocalizacion.length, 0);
  assert.equal(informe.rechazados.length, 2);
  assert.ok(informe.rechazados.every(r => r.campo === 'sector'));
});

test('sin resultados o con coordenadas fuera de la Comunitat Valenciana se rechaza', async () => {
  const sinResultado = await extraerConStub({
    coordenadas: { latitud: null, longitud: null, motivo: 'El portal no devolvió resultados.' },
  });
  assert.equal(sinResultado.entidades.length, 0);
  assert.match(sinResultado.informe.rechazados[0].motivo, /no devolvió resultados/);

  const fueraDeCV = await extraerConStub({
    coordenadas: { latitud: 40.4168, longitud: -3.7038, consulta: 'Madrid, España' },
  });
  assert.equal(fueraDeCV.entidades.length, 0);
  assert.match(fueraDeCV.informe.rechazados[0].motivo, /fuera de rango/);
});

test('discrepancia de provincia o municipio en CartoCiudad se rechaza', async () => {
  const otraProvincia = await extraerConStub({
    carto: { ...cartoPorDefecto, provinceCode: '03', province: 'Alicante' },
  });
  assert.equal(otraProvincia.entidades.length, 0);
  assert.match(otraProvincia.informe.rechazados[0].motivo, /provincia/);

  const otroMunicipio = await extraerConStub({
    carto: { ...cartoPorDefecto, muni: 'Torrent' },
  });
  assert.equal(otroMunicipio.entidades.length, 0);
  assert.match(otroMunicipio.informe.rechazados[0].motivo, /municipio/);
});

test('código postal inválido o de otra provincia se rechaza', async () => {
  const cpInvalido = await extraerConStub({
    carto: { ...cartoPorDefecto, postalCode: 'ABC' },
  });
  assert.equal(cpInvalido.entidades.length, 0);
  assert.match(cpInvalido.informe.rechazados[0].motivo, /código postal válido/);

  const cpOtraProvincia = await extraerConStub({
    carto: { ...cartoPorDefecto, postalCode: '03001' },
  });
  assert.equal(cpOtraProvincia.entidades.length, 0);
  assert.match(cpOtraProvincia.informe.rechazados[0].motivo, /no corresponde a la provincia/);
});

test('altitud inválida se rechaza', async () => {
  const { entidades, informe } = await extraerConStub({ altitud: null });
  assert.equal(entidades.length, 0);
  assert.match(informe.rechazados[0].motivo, /altitud válida/);
});

test('error o timeout de Selenium se registra como rechazo sin lanzar excepción', async () => {
  const { entidades, informe } = await extraerConStub({
    buscarCoordenadas: async () => { throw new Error('timeout de Selenium'); },
  });
  assert.equal(entidades.length, 0);
  assert.equal(informe.rechazados[0].categoria, 'servicio_externo');
  assert.match(informe.rechazados[0].motivo, /Error de Selenium: timeout/);
});

test('discrepancia entre coordenadas UTM y Selenium conserva UTM y registra aviso', async () => {
  // ~2.5 km al noreste de las UTM originales de FILA_BASE
  const { entidades, informe } = await extraerConStub({
    coordenadas: { latitud: 39.484, longitud: -0.375, consulta: 'València, España' },
  });

  assert.equal(entidades.length, 1);
  assert.ok(Math.abs(entidades[0].latitud - 39.462275) < 1e-4);
  assert.ok(Math.abs(entidades[0].longitud - -0.389809) < 1e-4);
  assert.ok(informe.geolocalizacion[0].discrepancia_utm_metros > 500);
  assert.ok(informe.avisos.some(a => a.campo === 'longitud,latitud' && /Discrepancia de/.test(a.mensaje)));
});

test('coordenadas UTM marcador 9999999 se reparan con Selenium cuando la geolocalización tiene éxito', async () => {
  const filaMarcador = 'POINT (9999999 9999999),364,1370,RESIDENCIAS,Geriatrico Donya Rosa,70,ROSA,"Av. Antonio Ramos Carratalá, 17",Entidad Privada,03014,Alacant/Alicante,l\'Alacantí,Alacant/Alicante,PERSONAS MAYORES,PERSONAS MAYORES,330525,a@b.es,965161991,1999-07-21 00:00:00,9999999,9999999';
  const { entidades, informe } = await extraerConStub({
    coordenadas: { latitud: 38.3452, longitud: -0.481, consulta: 'Av. Antonio Ramos Carratalá, 17, Alacant, España' },
    carto: { postalCode: '03015', provinceCode: '03', province: 'Alicante', muni: 'Alicante', address: 'ANTONIO RAMOS', portalNumber: '17' },
    altitud: 12,
  }, [filaMarcador]);

  assert.equal(entidades.length, 1);
  assert.equal(entidades[0].latitud, 38.3452);
  assert.equal(entidades[0].longitud, -0.481);
  assert.equal(entidades[0].codigo_postal, '03015');
  assert.equal(entidades[0].altitud, 12);
  assert.ok(informe.reparados.some(r => r.id === '364' && r.campo === 'latitud'));
  assert.ok(informe.reparados.some(r => r.id === '364' && r.campo === 'longitud'));
});

test('caché y modo estricto en Comunitat Valenciana', async () => {
  const raiz = mkdtempSync(path.join(tmpdir(), 'cv-geo-'));
  const rutaCache = path.join(raiz, 'cache.json');
  try {
    const estrictoVacio = await extraerCV(csvDe(), { exigirGeolocalizacion: true, rutaCache });
    assert.equal(estrictoVacio.entidades.length, 0);
    assert.match(estrictoVacio.informe.rechazados[0].motivo, /Sin geolocalización en caché/);

    const primero = crearStub();
    const geoUno = await crearGeocodificador({
      buscarCoordenadas: primero.buscar,
      fetchFn: primero.fetchFn,
      rutaCache,
      validarCoordenadas: coordenadasValidasCV,
    });
    await extraerCV(csvDe(), { geocodificar: true, geocodificador: geoUno });
    await geoUno.cerrar();
    assert.ok(readFileSync(rutaCache, 'utf8').includes('46007'));

    const estrictoConCache = await extraerCV(csvDe(), { exigirGeolocalizacion: true, rutaCache });
    assert.equal(estrictoConCache.entidades.length, 1);
    assert.equal(estrictoConCache.entidades[0].codigo_postal, '46007');
    assert.equal(estrictoConCache.informe.geolocalizacion[0].desdeCache, true);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('utilidades: coordenadasValidasCV, mismoMunicipio bilingüe y distanciaMetros', () => {
  assert.equal(coordenadasValidasCV(39.4622, -0.3898), true);
  assert.equal(coordenadasValidasCV(28.1235, -15.4363), false);
  assert.equal(mismoMunicipio('la Vila Joiosa/Villajoyosa', 'Villajoyosa'), true);
  assert.equal(mismoMunicipio('Alacant/Alicante', 'Alicante'), true);
  assert.equal(mismoMunicipio("l'Alcora", 'Alcora'), true);
  assert.ok(distanciaMetros(39.4622, -0.3898, 39.4622, -0.3898) < 1);
});
