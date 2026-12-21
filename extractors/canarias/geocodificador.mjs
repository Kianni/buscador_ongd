/**
 * @fileoverview Geocodificador de entidades mediante Selenium (coordenadas-gps.com)
 * con respaldo HTTP en la API de CartoCiudad para obtener latitud, longitud y código postal.
 * Las fuentes de búsqueda se pueden inyectar/sustituir en las pruebas.
 */
import { Builder, By, until } from 'selenium-webdriver';
import fs from 'node:fs';
import { Options, ServiceBuilder } from 'selenium-webdriver/chrome.js';

/** URL del portal web usado mediante Selenium para geocodificación directa e inversa. */
const URL_COORDENADAS_GPS = 'https://www.coordenadas-gps.com/';
/** Endpoint de geocodificación directa de CartoCiudad (respaldo HTTP). */
const URL_CARTOCIUDAD_FIND = 'https://www.cartociudad.es/geocoder/api/geocoder/find';
/** Endpoint de geocodificación inversa de CartoCiudad para resolver código postal. */
const URL_CARTOCIUDAD_REVERSE = 'https://www.cartociudad.es/geocoder/api/geocoder/reverseGeocode';

/**
 * Extrae latitud y longitud de una respuesta JSON de CartoCiudad.
 * Si `lat`/`lng` no son finitos, intenta parsear la geometría WKT `POINT(lon lat)`.
 *
 * @param {object} datos - Respuesta JSON del servicio CartoCiudad.
 * @returns {{ latitud: number|null, longitud: number|null }} Coordenadas extraídas o `null`.
 */
function extraerCoordsCartoCiudad(datos) {
  if (!datos || typeof datos !== 'object') return { latitud: null, longitud: null };
  let latitud = Number(datos.lat);
  let longitud = Number(datos.lng);
  if ((!Number.isFinite(latitud) || !Number.isFinite(longitud)) && typeof datos.geom === 'string') {
    // Expresión regular para extraer coordenadas de formato WKT `POINT(longitud latitud)`.
    const m = /POINT\s*\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/i.exec(datos.geom);
    if (m) {
      longitud = Number(m[1]);
      latitud = Number(m[2]);
    }
  }
  return { latitud, longitud };
}

/**
 * Consulta la API HTTP de CartoCiudad intentando progresivamente desde la dirección completa
 * hasta el municipio como respaldo cuando falla o no está disponible Selenium.
 *
 * @param {object} entidad - Entidad normalizada con `direccion` y `en_localidad`.
 * @param {(lat: number, lon: number) => boolean} validar - Función validadora de rango geográfico.
 * @returns {Promise<{ consulta: string|null, latitud: number|null, longitud: number|null, codigo_postal: string|null, motivo: string|null, fuente?: string }>} Resultado de la búsqueda.
 */
async function buscarCoordenadasCartoCiudad(entidad, validar) {
  const direccion = String(entidad.direccion ?? '').replace(/\s+/g, ' ').trim();
  const municipio = String(entidad.en_localidad?.nombre ?? '').trim();
  const provincia = String(entidad.en_localidad?.en_provincia?.nombre ?? '').trim();
  const provinciaCodigo = String(entidad.en_localidad?.en_provincia?.codigo ?? '').trim();
  if (!direccion || !municipio) {
    return { consulta: null, latitud: null, longitud: null, codigo_postal: null, motivo: 'Falta la dirección o el municipio.' };
  }

  const direccionSimple = direccion.split(',')[0].trim();
  const consultas = [...new Set([
    [direccion, municipio, provincia && normalizar(provincia) !== normalizar(municipio) ? provincia : null, 'España'].filter(Boolean).join(', '),
    direccionSimple && direccionSimple !== direccion ? [direccionSimple, municipio, 'España'].filter(Boolean).join(', ') : null,
    [municipio, provincia && normalizar(provincia) !== normalizar(municipio) ? provincia : null, 'España'].filter(Boolean).join(', '),
  ].filter(Boolean))];

  for (const consulta of consultas) {
    try {
      const res = await fetch(`${URL_CARTOCIUDAD_FIND}?q=${encodeURIComponent(consulta)}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const datos = await res.json();
      const { latitud, longitud } = extraerCoordsCartoCiudad(datos);
      if (!validar(latitud, longitud)) continue;
      const cp = /^\d{5}$/.test(String(datos.postalCode ?? '')) &&
        (!provinciaCodigo || String(datos.postalCode).slice(0, 2) === provinciaCodigo)
        ? String(datos.postalCode)
        : null;
      return { consulta, latitud, longitud, codigo_postal: cp, motivo: null, fuente: 'cartociudad' };
    } catch {
      // Siguiente consulta alternativa
    }
  }
  return { consulta: consultas[0] ?? null, latitud: null, longitud: null, codigo_postal: null, motivo: 'CartoCiudad no devolvió coordenadas válidas.' };
}

/**
 * Obtiene el código postal mediante geocodificación inversa en CartoCiudad,
 * verificando que tenga 5 dígitos y coincida con el prefijo provincial esperado.
 *
 * @param {number} latitud - Latitud geográfica.
 * @param {number} longitud - Longitud geográfica.
 * @param {string} provinciaCodigo - Código INE provincial esperado (2 dígitos).
 * @returns {Promise<string|null>} Código postal válido o `null`.
 */
async function buscarCodigoPostalCartoCiudad(latitud, longitud, provinciaCodigo) {
  try {
    const res = await fetch(
      `${URL_CARTOCIUDAD_REVERSE}?lon=${encodeURIComponent(longitud)}&lat=${encodeURIComponent(latitud)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return null;
    const datos = await res.json();
    const cp = String(datos?.postalCode ?? '').trim();
    const provincia = String(provinciaCodigo ?? '');
    return /^\d{5}$/.test(cp) && (!provincia || cp.slice(0, 2) === provincia) ? cp : null;
  } catch {
    return null;
  }
}


/**
 * Normaliza un topónimo eliminando tildes (`[\u0300-\u036f]`), texto entre paréntesis
 * (`\([^)]*\)`), artículos/preposiciones comunes y caracteres no alfanuméricos.
 *
 * @param {unknown} texto - Nombre geográfico a normalizar.
 * @returns {string} Texto normalizado en minúsculas.
 */
const normalizar = texto => String(texto ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\([^)]*\)/g, ' ')
  .replace(/\b(las|los|la|el|de|del|da|san|santa)\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

/**
 * Compara dos nombres de municipio tolerando artículos, paréntesis y diferencias
 * de denominación habituales (como "La Laguna" vs "San Cristóbal de La Laguna").
 *
 * @param {string} esperado - Nombre del municipio esperado.
 * @param {string} obtenido - Nombre del municipio devuelto por un servicio externo.
 * @returns {boolean} `true` si representan el mismo municipio.
 */
export function mismoMunicipio(esperado, obtenido) {
  const claveEsperada = normalizar(esperado);
  const claveObtenida = normalizar(obtenido);
  // Tolerancia entre el nombre oficial de La Laguna y su nombre corto en el registro canario.
  if (new Set(['laguna', 'cristobal laguna']).has(claveEsperada) &&
    new Set(['laguna', 'cristobal laguna']).has(claveObtenida)) return true;
  const a = new Set(claveEsperada.split(' ').filter(Boolean));
  const b = new Set(claveObtenida.split(' ').filter(Boolean));
  return a.size > 0 && b.size > 0 && a.size === b.size && [...a].every(t => b.has(t));
}

/**
 * Comprueba que las coordenadas sean finitas y estén dentro del rectángulo geográfico de Canarias.
 *
 * @param {number} latitud - Latitud en grados decimales.
 * @param {number} longitud - Longitud en grados decimales.
 * @returns {boolean} `true` si están dentro de Canarias.
 */
export function coordenadasValidas(latitud, longitud) {
  return Number.isFinite(latitud) && Number.isFinite(longitud) &&
    latitud >= 27.5 && latitud <= 29.5 && longitud >= -18.5 && longitud <= -13;
}

/**
 * Comprueba que las coordenadas sean finitas y estén dentro del rango geográfico de España.
 *
 * @param {number} latitud - Latitud en grados decimales.
 * @param {number} longitud - Longitud en grados decimales.
 * @returns {boolean} `true` si están dentro de España.
 */
export const coordenadasValidasEspana = (latitud, longitud) =>
  Number.isFinite(latitud) && Number.isFinite(longitud) &&
  latitud >= 27 && latitud <= 45 && longitud >= -19 && longitud <= 5;

/**
 * Comprueba de forma segura si existe una ruta en el sistema de archivos.
 *
 * @param {string} ruta - Ruta al archivo o ejecutable.
 * @returns {boolean} `true` si existe y es accesible.
 */
function existe(ruta) {
  try { return fs.existsSync(ruta); } catch { return false; }
}

/**
 * Inicializa una instancia de Chrome/Chromium con Selenium WebDriver,
 * bloqueando avisos de geolocalización del navegador y buscando binarios locales si existen.
 *
 * @param {boolean} [headless=true] - Si `true`, ejecuta Chrome sin interfaz gráfica.
 * @returns {Promise<import('selenium-webdriver').WebDriver>} Driver de Selenium listo para usar.
 */
async function crearNavegador(headless = true) {
  const opciones = new Options();
  opciones.addArguments(...(headless ? ['--headless=new'] : []), '--disable-dev-shm-usage', '--no-sandbox', '--log-level=3', '--deny-permission-prompts');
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

/**
 * Navega a `coordenadas-gps.com` si aún no está cargado, cierra el banner de cookies
 * en la primera visita, espera a la inicialización del mapa y silencia `window.alert`.
 *
 * @param {import('selenium-webdriver').WebDriver} driver - Instancia activa de WebDriver.
 * @returns {Promise<void>}
 */
async function prepararPagina(driver) {
  let urlActual = '';
  try { urlActual = await driver.getCurrentUrl(); } catch {}
  if (!urlActual.startsWith(URL_COORDENADAS_GPS)) {
    await driver.get(URL_COORDENADAS_GPS);
  }

  const consentimientoComprobado = await driver.executeScript(() => {
    if (window.__consentimientoComprobado) return true;
    window.__consentimientoComprobado = true;
    return false;
  });
  if (!consentimientoComprobado) {
    try {
      const consentir = await driver.wait(until.elementLocated(By.css('button.fc-cta-consent')), 5000);
      if (await consentir.isDisplayed()) {
        await consentir.click();
        await driver.wait(async () => !(await driver.executeScript(
          () => Boolean(document.querySelector('.fc-consent-root')),
        )), 5000);
      }
    } catch {
      // Solo se espera el aviso de consentimiento durante la primera consulta de la sesión.
    }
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

/** Localizador XPath insensible a mayúsculas para el botón "Obtener Coordenadas GPS". */
const BOTON_COORDENADAS = By.xpath(
  "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]|" +
  "//input[@type='submit' and contains(translate(@value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]",
);
/** Localizador CSS para el botón de geocodificación inversa (coordenadas -> dirección). */
const BOTON_DIRECCION = By.css('button[onclick="codeLatLng(1)"]');

/**
 * Crea un buscador Selenium reutilizable con respaldo HTTP en CartoCiudad.
 * Si Selenium falla por timeout o desconexión, se deshabilita para el resto de la sesión
 * y las consultas pasan automáticamente a CartoCiudad.
 *
 * @param {object} [opciones={}] - Configuración del buscador.
 * @param {(lat: number, lon: number) => boolean} [opciones.validar=coordenadasValidas] - Validador de coordenadas.
 * @param {boolean} [opciones.headless=true] - Modo sin cabeza para Chrome.
 * @returns {Promise<{ buscar: Function, cerrar: Function, buscarCodigoPostal: Function }>} Interfaz del buscador.
 */
export async function crearBuscadorCoordenadas({ validar = coordenadasValidas, headless = true } = {}) {
  let driver = null;
  let seleniumDisponible = true;

  async function buscarUnaVez(entidad) {
    const direccion = String(entidad.direccion ?? '').replace(/\s+/g, ' ').trim();
    const municipio = String(entidad.en_localidad?.nombre ?? '').trim();
    const provincia = String(entidad.en_localidad?.en_provincia?.nombre ?? '').trim();
    if (!direccion || !municipio) {
      return { consulta: null, latitud: null, longitud: null, motivo: 'Falta la dirección o el municipio.' };
    }

    const consulta = [
      direccion,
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
      latitud: validar(latitud, longitud) ? latitud : null,
      longitud: validar(latitud, longitud) ? longitud : null,
      motivo: valores.err ? `El portal respondió: ${valores.err}` : null,
    };
  }

  async function buscarCodigoPostal(latitud, longitud, _municipio, provinciaCodigo) {
    if (!driver) driver = await crearNavegador(headless);
    await prepararPagina(driver);
    await driver.executeScript((lat, lon) => {
      window.__geoAlert = null;
      const direccion = document.getElementById('address');
      if (direccion) direccion.value = '';
      const geoAddr = document.getElementById('geocodedAddress');
      if (geoAddr) geoAddr.textContent = '';
      const campoLat = document.getElementById('latitude');
      const campoLon = document.getElementById('longitude');
      if (campoLat) campoLat.value = String(lat);
      if (campoLon) campoLon.value = String(lon);
    }, latitud, longitud);
    const boton = await driver.wait(until.elementLocated(BOTON_DIRECCION), 10000);
    await driver.executeScript(
      'arguments[0].scrollIntoView({ block: "center" }); arguments[0].click();',
      boton,
    );
    try {
      await driver.wait(async () => {
        const estado = await driver.executeScript(() => ({
          addr: document.getElementById('address')?.value ?? '',
          geo: document.getElementById('geocodedAddress')?.textContent ?? '',
          err: window.__geoAlert,
        }));
        return Boolean(estado.err) || estado.addr.trim() !== '' || estado.geo.trim() !== '';
      }, 8000);
    } catch {
      return null;
    }
    const texto = await driver.executeScript(() => [
      document.getElementById('address')?.value ?? '',
      document.getElementById('geocodedAddress')?.textContent ?? '',
    ].join(' '));
    // Extrae códigos postales de 5 dígitos de la dirección resuelta y filtra por el prefijo provincial.
    const cpCandidatos = [...new Set(texto.match(/\b\d{5}\b/g) ?? [])];
    const provincia = String(provinciaCodigo ?? '');
    return cpCandidatos.find(valor => !provincia || valor.slice(0, 2) === provincia) ?? null;
  }

  return {
    async buscar(entidad) {
      if (seleniumDisponible) {
        if (!driver) {
          try { driver = await crearNavegador(headless); }
          catch { seleniumDisponible = false; }
        }
        if (seleniumDisponible && driver) {
          try {
            const res = await buscarUnaVez(entidad);
            if (res?.latitud != null && res?.longitud != null) return res;
          } catch (error) {
            // Si el error indica caída o timeout de la sesión de navegador, desactiva Selenium y pasa a CartoCiudad.
            if (/Wait timed out|invalid session id|session deleted|not connected to devtools|disconnected/i.test(error.message)) {
              seleniumDisponible = false;
              try { await driver.quit(); } catch {}
              driver = null;
            }
          }
        }
      }
      return buscarCoordenadasCartoCiudad(entidad, validar);
    },
    async cerrar() {
      if (driver) {
        try { await driver.quit(); } catch {}
        driver = null;
      }
    },
    async buscarCodigoPostal(latitud, longitud, municipio, provinciaCodigo) {
      if (seleniumDisponible) {
        try {
          const cp = await buscarCodigoPostal(latitud, longitud, municipio, provinciaCodigo);
          if (cp) return cp;
        } catch (error) {
          if (/Wait timed out|invalid session id|session deleted|not connected to devtools|disconnected/i.test(error?.message ?? '')) {
            seleniumDisponible = false;
            if (driver) { try { await driver.quit(); } catch {} driver = null; }
          }
        }
      }
      return buscarCodigoPostalCartoCiudad(latitud, longitud, provinciaCodigo);
    },
  };
}

/**
 * Crea el geocodificador principal para entidades.
 * Combina la búsqueda de coordenadas y la resolución inversa de código postal,
 * permitiendo inyectar funciones simuladas para pruebas unitarias.
 *
 * @param {object} [opciones={}] - Opciones de configuración.
 * @param {Function|null} [opciones.buscarCoordenadas=null] - Función personalizada de búsqueda de coordenadas.
 * @param {Function|null} [opciones.buscarCodigoPostal=null] - Función personalizada de búsqueda de CP.
 * @param {string} [opciones.territorio='CAN'] - Territorio ('CAN' usa límites de Canarias; otro valor usa España).
 * @param {boolean} [opciones.headless=true] - Ejecuta Selenium en modo headless.
 * @returns {Promise<{ geocodificar: (entidad: object) => Promise<object>, cerrar: () => Promise<void> }>} Geocodificador con métodos `geocodificar` y `cerrar`.
 */
export async function crearGeocodificador({
  buscarCoordenadas = null,
  buscarCodigoPostal = null,
  territorio = 'CAN',
  headless = true,
} = {}) {
  const buscadorPropio = !buscarCoordenadas || !buscarCodigoPostal;
  const validar = territorio === 'CAN' ? coordenadasValidas : coordenadasValidasEspana;
  const buscador = buscadorPropio ? await crearBuscadorCoordenadas({ validar, headless }) : null;
  const buscar = buscarCoordenadas ?? (entidad => buscador.buscar(entidad));
  const buscarCp = buscarCodigoPostal ?? ((...args) => buscador.buscarCodigoPostal(...args));

  return {
    async geocodificar(entidad) {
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
      const provinciaEsperada = String(entidad.en_localidad?.en_provincia?.codigo ?? '');
      const incidencias = [];

      let codigoPostal = null;
      try {
        codigoPostal = await buscarCp(
          latitud,
          longitud,
          entidad.en_localidad?.nombre,
          provinciaEsperada,
        );
      } catch (error) {
        incidencias.push(`Error consultando el CP con Selenium: ${error.message}`);
      }
      if (!codigoPostal) {
        incidencias.push('Selenium no devolvió un código postal válido para la provincia esperada.');
      }

      const resultado = {
        estado: 'ok',
        consulta,
        candidato: null,
        codigo_postal: codigoPostal ?? null,
        latitud,
        longitud,
        motivo: incidencias.length ? incidencias.join(' ') : null,
      };
      return resultado;
    },
    async cerrar() {
      if (buscador) await buscador.cerrar();
    },
  };
}
