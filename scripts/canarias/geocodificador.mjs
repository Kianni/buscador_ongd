// Geolocalización de entidades canarias: Selenium para lat/lon, CartoCiudad para CP y
// Open-Meteo para altitud. Las tres fuentes se pueden sustituir en las pruebas.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Builder, By, until } from 'selenium-webdriver';
import { Options, ServiceBuilder } from 'selenium-webdriver/chrome.js';

const URL_COORDENADAS_GPS = 'https://www.coordenadas-gps.com/';
const URL_CARTOCIUDAD = 'https://www.cartociudad.es/geocoder/api/geocoder/reverseGeocode';
const URL_ALTITUD = 'https://api.open-meteo.com/v1/elevation';

export const RUTA_CACHE = fileURLToPath(new URL('./cache_geolocalizacion.json', import.meta.url));

const normalizar = texto => String(texto ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\([^)]*\)/g, ' ')
  .replace(/\b[ld]'/g, ' ')
  .replace(/\b(las|los|la|el|les|els|de|del|dels|da|san|santa|sant)\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const variantesMunicipio = texto => {
  const limpio = String(texto ?? '').trim();
  if (!limpio) return [];
  const partes = limpio.split('/').map(p => p.trim()).filter(Boolean);
  return partes.length > 1 ? [limpio, ...partes] : [limpio];
};

/** Compara el municipio esperado con el devuelto por CartoCiudad, tolerando artículos, paréntesis y nombres bilingües. */
export function mismoMunicipio(esperado, obtenido) {
  const tokens = v => new Set(normalizar(v).split(' ').filter(Boolean));
  const varsA = variantesMunicipio(esperado).map(tokens).filter(s => s.size > 0);
  const varsB = variantesMunicipio(obtenido).map(tokens).filter(s => s.size > 0);
  return varsA.some(a => varsB.some(b => a.size === b.size && [...a].every(t => b.has(t))));
}

/** Acepta solo coordenadas finitas dentro del archipiélago canario. */
export function coordenadasValidas(latitud, longitud) {
  return Number.isFinite(latitud) && Number.isFinite(longitud) &&
    latitud >= 27.5 && latitud <= 29.5 && longitud >= -18.5 && longitud <= -13;
}

/** Acepta solo coordenadas finitas dentro de la Comunitat Valenciana. */
export function coordenadasValidasCV(latitud, longitud) {
  return Number.isFinite(latitud) && Number.isFinite(longitud) &&
    latitud >= 37.8 && latitud <= 40.9 && longitud >= -1.6 && longitud <= 0.8;
}

/** Distancia aproximada en metros entre dos coordenadas WGS84 (Haversine). */
export function distanciaMetros(lat1, lon1, lat2, lon2) {
  const rad = g => (g * Math.PI) / 180;
  const R = 6371000;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function existe(ruta) {
  try { return fs.existsSync(ruta); } catch { return false; }
}

async function crearNavegador() {
  const opciones = new Options();
  opciones.addArguments('--headless=new', '--disable-dev-shm-usage', '--no-sandbox', '--log-level=3', '--deny-permission-prompts');
  opciones.setUserPreferences({
    'profile.default_content_setting_values.geolocation': 2,
    'profile.managed_default_content_settings.geolocation': 2,
  });

  const binario = [process.env.CHROME_BIN, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']
    .find(ruta => ruta && existe(ruta));
  if (binario) opciones.setChromeBinaryPath(binario);

  const controlador = [process.env.CHROMEDRIVER, '/usr/bin/chromedriver']
    .find(ruta => ruta && existe(ruta));
  const servicio = controlador ? new ServiceBuilder(controlador) : undefined;
  const constructor = new Builder().forBrowser('chrome').setChromeOptions(opciones);
  return servicio ? constructor.setChromeService(servicio).build() : constructor.build();
}

async function prepararPagina(driver) {
  let urlActual = '';
  try { urlActual = await driver.getCurrentUrl(); } catch {}
  if (!urlActual.startsWith(URL_COORDENADAS_GPS)) {
    await driver.get(URL_COORDENADAS_GPS);
  }

  try {
    const consentir = await driver.wait(until.elementLocated(By.css('button.fc-cta-consent')), 5000);
    if (await consentir.isDisplayed()) {
      await consentir.click();
      await driver.wait(async () => !(await driver.executeScript(
        () => Boolean(document.querySelector('.fc-consent-root')),
      )), 5000);
    }
  } catch {
    // El consentimiento ya estaba guardado o no aparece.
  }

  await driver.wait(until.elementLocated(By.id('address')), 15000);
  await driver.executeScript(() => {
    document.getElementById('map_canvas')?.scrollIntoView({ block: 'center' });
    document.getElementById('address')?.scrollIntoView({ block: 'center' });
  });
  await driver.wait(async () => driver.executeScript(() => {
    if (typeof window.gl_map === 'object' && window.gl_map !== null) return true;
    if (typeof window.initializeMap === 'function' && !window.mapLoaded) {
      try {
        window.appeared = 1;
        if (window.geoloc === 0) window.geoloc = 2;
        window.initializeMap();
      } catch {}
    }
    return typeof window.gl_map === 'object' && window.gl_map !== null;
  }), 10000);

  // Silencia el alert de "Error de geolocalización" para que no bloquee el navegador.
  await driver.executeScript(() => {
    if (!window.__alertSilenciado) {
      window.alert = mensaje => { window.__geoAlert = String(mensaje ?? ''); };
      window.__alertSilenciado = true;
    }
  });
}

const BOTON_COORDENADAS = By.xpath(
  "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]|" +
  "//input[@type='submit' and contains(translate(@value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]",
);

/** Crea un buscador Selenium reutilizable. `buscar(entidad)` devuelve coords o null. */
export async function crearBuscadorCoordenadas({ validarCoordenadas = coordenadasValidas } = {}) {
  let driver = null;

  async function buscarUnaVez(entidad) {
    const direccion = String(entidad.direccion ?? '').replace(/\s+/g, ' ').trim();
    const nombre = String(entidad.nombre ?? '').replace(/\s+/g, ' ').trim();
    const municipio = String(entidad.en_localidad?.nombre ?? '').split('/')[0].trim();
    const provincia = String(entidad.en_localidad?.en_provincia?.nombre ?? '').split('/')[0].trim();
    const cp = String(entidad.codigo_postal ?? '').trim();
    const via = direccion || nombre;
    if (!via || !municipio) {
      return { consulta: null, latitud: null, longitud: null, motivo: 'Falta la dirección o el municipio.' };
    }

    const consulta = [
      via,
      /^\d{5}$/.test(cp) ? cp : null,
      municipio,
      provincia && normalizar(provincia) !== normalizar(municipio) ? provincia : null,
      'España',
    ].filter(Boolean).join(', ');

    await prepararPagina(driver);
    await driver.executeScript(texto => {
      window.__geoAlert = null;
      const lat = document.getElementById('latitude');
      const lon = document.getElementById('longitude');
      if (lat) lat.value = '';
      if (lon) lon.value = '';
      const campo = document.getElementById('address');
      if (campo) {
        campo.value = texto;
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        campo.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, consulta);

    const boton = await driver.wait(until.elementLocated(BOTON_COORDENADAS), 15000);
    await boton.click();

    try {
      await driver.wait(async () => {
        const res = await driver.executeScript(() => ({
          lat: document.getElementById('latitude')?.value ?? '',
          lon: document.getElementById('longitude')?.value ?? '',
          err: window.__geoAlert,
        }));
        return Boolean(res.err) || (res.lat !== '' && res.lon !== '');
      }, 8000);
    } catch {
      // Sin respuesta: los campos quedan vacíos y se considera sin resultado.
    }

    const valores = await driver.executeScript(() => ({
      lat: document.getElementById('latitude')?.value ?? '',
      lon: document.getElementById('longitude')?.value ?? '',
      err: window.__geoAlert ?? null,
    }));
    const latitud = Number(String(valores.lat).replace(',', '.'));
    const longitud = Number(String(valores.lon).replace(',', '.'));

    return {
      consulta,
      latitud: validarCoordenadas(latitud, longitud) ? latitud : null,
      longitud: validarCoordenadas(latitud, longitud) ? longitud : null,
      motivo: valores.err ? `El portal respondió: ${valores.err}` : null,
    };
  }

  return {
    async buscar(entidad) {
      if (!driver) driver = await crearNavegador();
      try {
        return await buscarUnaVez(entidad);
      } catch (error) {
        if (/invalid session id|session deleted|not connected to devtools|disconnected/i.test(error.message)) {
          try { await driver.quit(); } catch {}
          driver = null;
          try {
            return await this.buscar(entidad);
          } catch (reintentado) {
            return { consulta: null, latitud: null, longitud: null, motivo: `Error de Selenium: ${reintentado.message}` };
          }
        }
        return { consulta: null, latitud: null, longitud: null, motivo: `Error de Selenium: ${error.message}` };
      }
    },
    async cerrar() {
      if (driver) {
        try { await driver.quit(); } catch {}
        driver = null;
      }
    },
  };
}

function leerCache(ruta) {
  if (!ruta || !existe(ruta)) return {};
  try {
    const datos = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    return datos && typeof datos === 'object' ? datos : {};
  } catch {
    return {};
  }
}

function guardarCache(ruta, cache) {
  if (!ruta) return;
  try {
    fs.writeFileSync(ruta, JSON.stringify(cache, null, 2));
  } catch (error) {
    console.warn(`No se pudo guardar la caché de geolocalización: ${error.message}`);
  }
}

async function consultarJson(url, fetchFn) {
  const respuesta = await fetchFn(url, {
    signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/json' },
  });
  if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status}`);
  return respuesta.json();
}

export async function consultarCartoCiudad(latitud, longitud, fetchFn = fetch) {
  const parametros = new URLSearchParams({ lat: String(latitud), lon: String(longitud) });
  const datos = await consultarJson(`${URL_CARTOCIUDAD}?${parametros}`, fetchFn);
  return {
    codigo_postal: /^\d{5}$/.test(String(datos.postalCode ?? '')) ? String(datos.postalCode) : null,
    provincia_codigo: String(datos.provinceCode ?? ''),
    provincia_nombre: String(datos.province ?? ''),
    municipio: String(datos.muni ?? datos.poblacion ?? ''),
    direccion: String(datos.address ?? ''),
    numero: String(datos.portalNumber ?? ''),
  };
}

export async function consultarAltitud(latitud, longitud, fetchFn = fetch) {
  const parametros = new URLSearchParams({ latitude: String(latitud), longitude: String(longitud) });
  const datos = await consultarJson(`${URL_ALTITUD}?${parametros}`, fetchFn);
  const valor = datos?.elevation?.[0];
  if (valor === null || valor === undefined) return null;
  const altitud = Number(valor);
  return Number.isFinite(altitud) && altitud >= -500 && altitud <= 9000 ? altitud : null;
}

/**
 * Crea el geocodificador. Sin `buscarCoordenadas` usa Selenium real; con
 * `soloCache: true` no abre navegador y solo acepta resultados ya guardados.
 */
export async function crearGeocodificador({
  buscarCoordenadas = null,
  fetchFn = fetch,
  rutaCache = RUTA_CACHE,
  soloCache = false,
  validarCoordenadas = coordenadasValidas,
  comandoCache = 'node scripts/canarias/extractor.mjs --geocodificar',
} = {}) {
  const buscadorPropio = !buscarCoordenadas && !soloCache;
  const buscador = buscadorPropio ? await crearBuscadorCoordenadas({ validarCoordenadas }) : null;
  const buscar = buscarCoordenadas ?? (entidad => buscador.buscar(entidad));
  const cache = leerCache(rutaCache);

  return {
    async geocodificar(entidad) {
      const id = entidad.cod_entidad;
      if (cache[id]) return { estado: 'ok', ...cache[id], desdeCache: true };

      if (soloCache) {
        return {
          estado: 'sin_resultado',
          motivo: `Sin geolocalización en caché; ejecuta \`${comandoCache}\`.`,
        };
      }

      let consultaSelenium;
      try {
        consultaSelenium = await buscar(entidad);
      } catch (error) {
        return {
          estado: 'sin_resultado',
          motivo: `Error de Selenium: ${error.message}`,
        };
      }
      if (!consultaSelenium?.latitud || !consultaSelenium?.longitud) {
        return {
          estado: 'sin_resultado',
          consulta: consultaSelenium?.consulta ?? null,
          motivo: consultaSelenium?.motivo ?? 'El portal no devolvió coordenadas válidas.',
        };
      }

      const { latitud, longitud, consulta } = consultaSelenium;
      if (!validarCoordenadas(latitud, longitud)) {
        return {
          estado: 'sin_resultado',
          consulta: consulta ?? null,
          motivo: `Coordenadas fuera de rango: (${latitud}, ${longitud}).`,
        };
      }
      let candidato;
      try {
        candidato = await consultarCartoCiudad(latitud, longitud, fetchFn);
      } catch (error) {
        return { estado: 'sin_resultado', consulta, motivo: `Error consultando CartoCiudad: ${error.message}` };
      }

      const provinciaEsperada = String(entidad.en_localidad?.en_provincia?.codigo ?? '');
      if (candidato.provincia_codigo !== provinciaEsperada) {
        return {
          estado: 'sin_resultado', consulta, candidato,
          motivo: `CartoCiudad devuelve la provincia "${candidato.provincia_nombre || candidato.provincia_codigo || 'desconocida'}" (${candidato.provincia_codigo || 'sin código'}) pero se esperaba "${provinciaEsperada}".`,
        };
      }
      if (!mismoMunicipio(entidad.en_localidad?.nombre, candidato.municipio)) {
        return {
          estado: 'sin_resultado', consulta, candidato,
          motivo: `CartoCiudad devuelve el municipio "${candidato.municipio}" pero se esperaba "${entidad.en_localidad?.nombre}".`,
        };
      }
      if (!candidato.codigo_postal) {
        return { estado: 'sin_resultado', consulta, candidato, motivo: 'CartoCiudad no devolvió un código postal válido.' };
      }
      if (provinciaEsperada && candidato.codigo_postal.slice(0, 2) !== provinciaEsperada) {
        return {
          estado: 'sin_resultado', consulta, candidato,
          motivo: `El código postal "${candidato.codigo_postal}" no corresponde a la provincia "${provinciaEsperada}".`,
        };
      }

      let altitud;
      try {
        altitud = await consultarAltitud(latitud, longitud, fetchFn);
      } catch (error) {
        return { estado: 'sin_resultado', consulta, candidato, motivo: `Error consultando la altitud: ${error.message}` };
      }
      if (altitud === null) {
        return { estado: 'sin_resultado', consulta, candidato, motivo: 'No se pudo obtener una altitud válida.' };
      }

      const resultado = {
        estado: 'ok', consulta, candidato,
        codigo_postal: candidato.codigo_postal,
        latitud, longitud, altitud,
      };
      cache[id] = resultado;
      return resultado;
    },
    async cerrar() {
      if (buscador) await buscador.cerrar();
      guardarCache(rutaCache, cache);
    },
  };
}
