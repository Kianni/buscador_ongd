
/**
 * @fileoverview Extractor, normalizador y enriquecedor de entidades (ONGD y asociaciones)
 * de Cataluña a partir de un archivo XML oficial (o lista de registros ya parseada).
 *
 * Responsabilidades principales:
 * - Limpieza y normalización de textos, direcciones, teléfonos, correos y URLs.
 * - Resolución de municipios y provincias mediante el CSV oficial del INE/Idescat.
 * - Geocodificación directa e inversa (Selenium sobre coordenadas-gps.com con respaldo HTTP en CartoCiudad).
 * - Clasificación automática del ámbito de actuación mediante proveedores de IA.
 * - Generación del listado de entidades en el esquema común y de un informe detallado de calidad.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { stdin, stdout } = require('process');
const { pathToFileURL } = require('url');
const { XMLParser } = require('fast-xml-parser');
const { Builder, By, until } = require('selenium-webdriver');
const chrome = require('selenium-webdriver/chrome');

// ==========================================
// 1. FUNCIONES DE LIMPIEZA Y FORMATEO
// ==========================================

/**
 * Normaliza un texto eliminando espacios extremos, signos diacríticos (acentos, diéresis)
 * y convirtiéndolo a mayúsculas para facilitar comparaciones insensibles a formato.
 *
 * @param {*} texto - Valor de entrada a normalizar.
 * @returns {string|null} Texto normalizado en mayúsculas sin tildes, o `null` si está vacío.
 */
function normalizarTexto(texto) {
  if (texto === null || texto === undefined || String(texto).trim() === '') {
    return null;
  }

  return String(texto)
    .trim()
    .normalize('NFD') // Descompone caracteres acentuados en letra base + marca diacrítica
    .replace(/[\u0300-\u036f]/g, '') // Elimina las marcas diacríticas Unicode (rango U+0300..U+036F)
    .toUpperCase();
}

/**
 * Genera una clave alfanumérica compacta para búsquedas de municipios,
 * eliminando cualquier carácter que no sea letra A-Z o dígito 0-9.
 *
 * @param {*} texto - Nombre de municipio a convertir en clave de búsqueda.
 * @returns {string|null} Clave alfanumérica en mayúsculas, o `null` si no hay texto válido.
 */
function normalizarClaveMunicipio(texto) {
  const normalizado = normalizarTexto(texto);
  // Conserva únicamente letras ASCII en mayúscula y dígitos para tolerar guiones, apóstrofos o espacios
  return normalizado ? normalizado.replace(/[^A-Z0-9]/g, '') : null;
}

/**
 * Limpia un valor escalar colapsando múltiples espacios/saltos de línea en un solo espacio
 * y recortando los extremos.
 *
 * @param {*} valor - Valor a limpiar.
 * @returns {string|null} Cadena limpia o `null` si el valor es nulo, indefinido o queda vacío.
 */
function limpiar(valor) {
  if (valor === null || valor === undefined) return null;

  // Reemplaza cualquier secuencia de espacios en blanco (\s+) por un único espacio
  const t = String(valor).replace(/\s+/g, ' ').trim();
  return t === '' ? null : t;
}

// ==========================================
// 2. CARGA Y RESOLUCIÓN DEL CSV DE MUNICIPIOS
// ==========================================

/**
 * Tabla de correspondencia entre los dos primeros dígitos del código postal (prefijo)
 * y el código/nombre oficial de las cuatro provincias catalanas.
 *
 * @type {Record<string, {p_codigo: string, p_nombre: string}>}
 */
const TABLA_PROVINCIAS_CP = {
  '08': { p_codigo: '08', p_nombre: 'Barcelona' },
  '17': { p_codigo: '17', p_nombre: 'Girona' },
  '25': { p_codigo: '25', p_nombre: 'Lleida' },
  '43': { p_codigo: '43', p_nombre: 'Tarragona' }
};

/**
 * Parsea el contenido de un archivo CSV respetando campos entrecomillados,
 * comillas escapadas (`""`) y saltos de línea `\n` o `\r\n`.
 *
 * @param {string} contenido - Texto completo del archivo CSV.
 * @returns {string[][]} Matriz de filas y columnas (excluyendo filas completamente vacías).
 */
function parsearCSV(contenido) {
  const filas = [];
  let fila = [];
  let campo = '';
  let dentroComillas = false;

  // Recorrido carácter a carácter como máquina de estados para manejar comillas y separadores
  for (let i = 0; i < contenido.length; i++) {
    const caracter = contenido[i];

    if (caracter === '"') {
      // Comilla doble escapada dentro de un campo entrecomillado ("")
      if (dentroComillas && contenido[i + 1] === '"') {
        campo += '"';
        i++;
      } else {
        dentroComillas = !dentroComillas;
      }
    } else if (caracter === ',' && !dentroComillas) {
      // Fin de columna fuera de comillas
      fila.push(campo);
      campo = '';
    } else if (
      (caracter === '\n' || caracter === '\r') &&
      !dentroComillas
    ) {
      // Soporta terminadores Windows (\r\n) avanzando el índice si corresponde
      if (caracter === '\r' && contenido[i + 1] === '\n') {
        i++;
      }

      fila.push(campo);
      campo = '';

      if (fila.some(valor => valor.trim() !== '')) {
        filas.push(fila);
      }

      fila = [];
    } else {
      campo += caracter;
    }
  }

  // Agrega la última fila si el archivo no termina con salto de línea
  if (campo.length > 0 || fila.length > 0) {
    fila.push(campo);

    if (fila.some(valor => valor.trim() !== '')) {
      filas.push(fila);
    }
  }

  return filas;
}

/**
 * Carga el diccionario de municipios catalanes desde un archivo CSV y lo indexa
 * por clave normalizada tanto del nombre en XML como del nombre oficial.
 *
 * @param {string} rutaCSV - Ruta absoluta o relativa al archivo CSV de municipios.
 * @param {boolean} [silencioso=false] - Si es `true`, omite los mensajes informativos por consola.
 * @returns {Map<string, {l_nombre: string, l_codigo: string, p_codigo: string|null, p_nombre: string|null}>}
 * Mapa indexado por clave normalizada de municipio.
 * @throws {Error} Si el archivo no existe, carece de filas suficientes o le falta alguna columna obligatoria.
 */
function cargarDiccionarioDesdeCSV(rutaCSV, silencioso = false) {
  const diccionario = new Map();

  try {
    // Elimina posible BOM UTF-8 (\uFEFF) al inicio del archivo
    const csvData = fs.readFileSync(rutaCSV, 'utf8').replace(/^\uFEFF/, '');
    const filas = parsearCSV(csvData);

    if (filas.length < 2) {
      throw new Error('El CSV no contiene filas de municipios.');
    }

    const cabeceras = filas[0].map(cabecera => cabecera.trim());

    const indices = {
      municipioXml: cabeceras.indexOf('municipi_xml'),
      nombreOficial: cabeceras.indexOf('nombre_oficial'),
      codigoIne: cabeceras.indexOf('codigo_ine'),
      provinciaCodigo: cabeceras.indexOf('provincia_codigo'),
      provinciaNombre: cabeceras.indexOf('provincia_nombre')
    };

    for (const [nombre, indice] of Object.entries(indices)) {
      if (indice === -1) {
        throw new Error(`Falta la columna obligatoria "${nombre}" en el CSV.`);
      }
    }

    for (let i = 1; i < filas.length; i++) {
      const columnas = filas[i];

      const municipioXML = (columnas[indices.municipioXml] || '').trim();
      const nombreOficial = (columnas[indices.nombreOficial] || '').trim();
      const codigoIne = (columnas[indices.codigoIne] || '').trim();
      const provinciaCodigo = (columnas[indices.provinciaCodigo] || '').trim();
      const provinciaNombre = (columnas[indices.provinciaNombre] || '').trim();

      if (!municipioXML || !nombreOficial || !codigoIne) {
        continue;
      }

      const info = {
        l_nombre: nombreOficial,
        l_codigo: codigoIne,
        p_codigo: provinciaCodigo || null,
        p_nombre: provinciaNombre || null
      };

      // Indexa ambas variantes (nombre tal como aparece en el XML y nombre oficial INE)
      const claves = [
        normalizarClaveMunicipio(municipioXML),
        normalizarClaveMunicipio(nombreOficial)
      ];

      for (const clave of claves) {
        if (clave) {
          diccionario.set(clave, info);
        }
      }
    }

    if (!silencioso) {
      console.log(`   Municipios cargados: ${filas.length - 1}`);
      console.log(`   Claves de búsqueda creadas: ${diccionario.size}`);
    }

  } catch (error) {
    throw new Error(`Error al cargar el CSV: ${error.message}`);
  }

  return diccionario;
}

/**
 * Resuelve los códigos y nombres oficiales de localidad y provincia a partir del municipio
 * y, como respaldo para la provincia, del prefijo del código postal.
 *
 * @param {string|null} municipi - Nombre del municipio en origen.
 * @param {string|number|null} codiPostal - Código postal de la entidad.
 * @param {Map<string, {l_nombre: string, l_codigo: string, p_codigo: string|null, p_nombre: string|null}>} diccionarioMunicipios - Diccionario cargado desde el CSV.
 * @returns {{localidad_codigo: string|null, localidad_nombre: string|null, provincia_codigo: string|null, provincia_nombre: string|null}}
 * Objeto con los datos de localización resueltos.
 */
function resolverMunicipioProvincia(municipi, codiPostal, diccionarioMunicipios) {
  const resultado = {
    localidad_codigo: null,
    localidad_nombre: null,
    provincia_codigo: null,
    provincia_nombre: null
  };

  const muniClave = normalizarClaveMunicipio(municipi);

  if (muniClave && diccionarioMunicipios.has(muniClave)) {
    const info = diccionarioMunicipios.get(muniClave);

    resultado.localidad_codigo = info.l_codigo;
    resultado.localidad_nombre = info.l_nombre;
    resultado.provincia_codigo = info.p_codigo;
    resultado.provincia_nombre = info.p_nombre;

    return resultado;
  }

  // Respaldo: si el municipio no coincide, deduce al menos la provincia por los 2 primeros dígitos del CP
  if (codiPostal && /^\d{5}$/.test(String(codiPostal))) {
    const prefijo = String(codiPostal).substring(0, 2);

    if (TABLA_PROVINCIAS_CP[prefijo]) {
      resultado.provincia_codigo = TABLA_PROVINCIAS_CP[prefijo].p_codigo;
      resultado.provincia_nombre = TABLA_PROVINCIAS_CP[prefijo].p_nombre;
    }
  }

  return resultado;
}

/**
 * Genera posibles variantes de un nombre de municipio con artículo antepuesto o pospuesto
 * (por ejemplo, `"Hospitalet de Llobregat, l'"` -> `"l'Hospitalet de Llobregat"`, `"Masnou (el)"` -> `"el Masnou"`,
 * o sin artículo inicial) para maximizar la tasa de coincidencia con el diccionario oficial.
 *
 * @param {string|null} texto - Nombre del municipio en origen.
 * @returns {string[]} Lista única de variantes candidatas (incluyendo el texto original limpio).
 */
function variantesMunicipio(texto) {
  const t = limpiar(texto);
  if (!t) return [];

  const salida = new Set([t]);

  // Caso 1: artículo entre paréntesis al final, p. ej. "Masnou (el)" o "Hospitalet (l')"
  const parentesis = /^(.*?)\s*\(\s*(l'|el|la|els|les|los|las)\s*\)$/i.exec(t);

  if (parentesis) {
    const articulo = parentesis[2];
    const municipio = parentesis[1].trim();

    salida.add(
      `${articulo}${articulo.endsWith("'") ? '' : ' '}${municipio}`
    );
  }

  // Caso 2: artículo separado por coma o espacio al final, p. ej. "Hospitalet de Llobregat, l'"
  const final = /^(.*?)[\s,]+(l'|el|la|els|les|los|las)$/i.exec(t);

  if (final) {
    const articulo = final[2];

    salida.add(
      `${articulo}${articulo.endsWith("'") ? '' : ' '}${final[1].trim()}`
    );
  }

  // Caso 3: artículo al inicio, añadiendo también la forma sin artículo
  const inicial = /^(l'|el |la |els |les |los |las )(.*)$/i.exec(t);

  if (inicial) {
    salida.add(inicial[2].trim());
  }

  return [...salida];
}

// ==========================================
// 3. GEOCODIFICACIÓN CON SELENIUM
// ==========================================

/** URL del servicio web utilizado por Selenium para geocodificación directa e inversa. */
const URL_COORDENADAS_GPS = 'https://www.coordenadas-gps.com/';
/** Endpoint de geocodificación directa de la API REST de CartoCiudad (IGN). */
const URL_CARTOCIUDAD_FIND = 'https://www.cartociudad.es/geocoder/api/geocoder/find';
/** Endpoint de geocodificación inversa de la API REST de CartoCiudad (IGN). */
const URL_CARTOCIUDAD_REVERSE = 'https://www.cartociudad.es/geocoder/api/geocoder/reverseGeocode';

/**
 * Consulta las coordenadas geográficas mediante la API HTTP de CartoCiudad,
 * probando progresivamente desde la dirección completa hasta solo municipio y provincia.
 *
 * @param {string|null} direccion - Dirección postal normalizada.
 * @param {string|null} codigoPostal - Código postal de 5 dígitos.
 * @param {string|null} municipio - Nombre oficial del municipio.
 * @param {string|null} provincia - Nombre oficial de la provincia.
 * @returns {Promise<{latitud: number, longitud: number, fuente: 'cartociudad'}|null>}
 * Coordenadas válidas dentro de España o `null` si no hubo resultado.
 */
async function obtenerCoordenadasCartoCiudad(direccion, codigoPostal, municipio, provincia) {
  const direccionSimple = String(direccion ?? '').split(',')[0].trim();
  // Orden de especificidad decreciente para maximizar aciertos si falla el portal o el CP
  const consultas = [...new Set([
    [direccion, codigoPostal, municipio, provincia, 'España'].filter(Boolean).join(', '),
    [direccionSimple, municipio, provincia, 'España'].filter(Boolean).join(', '),
    [municipio, provincia, 'España'].filter(Boolean).join(', ')
  ].filter(Boolean))];

  for (const consulta of consultas) {
    try {
      const res = await fetch(`${URL_CARTOCIUDAD_FIND}?q=${encodeURIComponent(consulta)}`, {
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) continue;
      const datos = await res.json();
      let latitud = Number(datos?.lat);
      let longitud = Number(datos?.lng);
      // Si la respuesta no trae lat/lng directos, intenta extraerlos de la geometría WKT: POINT(lon lat)
      if ((!Number.isFinite(latitud) || !Number.isFinite(longitud)) && typeof datos?.geom === 'string') {
        const m = /POINT\s*\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/i.exec(datos.geom);
        if (m) {
          longitud = Number(m[1]);
          latitud = Number(m[2]);
        }
      }
      if (coordenadasValidas(latitud, longitud)) {
        return { latitud, longitud, fuente: 'cartociudad' };
      }
    } catch {
      // Siguiente alternativa
    }
  }
  return null;
}

/**
 * Obtiene el código postal a partir de unas coordenadas usando geocodificación inversa
 * en CartoCiudad y verifica que pertenezca a la provincia esperada.
 *
 * @param {number} latitud - Latitud en grados decimales.
 * @param {number} longitud - Longitud en grados decimales.
 * @param {string|number} codigoProvincia - Código de provincia de 2 dígitos esperado.
 * @returns {Promise<string|null>} Código postal de 5 dígitos validado, o `null` si no coincide o falla.
 */
async function obtenerCodigoPostalCartoCiudad(latitud, longitud, codigoProvincia) {
  try {
    const res = await fetch(
      `${URL_CARTOCIUDAD_REVERSE}?lon=${encodeURIComponent(longitud)}&lat=${encodeURIComponent(latitud)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const datos = await res.json();
    const cp = String(datos?.postalCode ?? '').trim();
    const provincia = String(codigoProvincia ?? '');
    return /^\d{5}$/.test(cp) && (!provincia || cp.slice(0, 2) === provincia) ? cp : null;
  } catch {
    return null;
  }
}

/**
 * Comprueba que un par de coordenadas sea numérico finito y se encuentre dentro
 * del rectángulo geográfico aproximado de España (incluyendo Canarias y Baleares).
 *
 * @param {number} lat - Latitud a validar.
 * @param {number} lon - Longitud a validar.
 * @returns {boolean} `true` si las coordenadas son válidas y caen dentro de España.
 */
function coordenadasValidas(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= 27 && lat <= 45 &&
    lon >= -19 && lon <= 5
  );
}

/**
 * Elimina indicaciones de planta, piso, puerta o local al final de una dirección
 * para evitar que los geocodificadores fallen al buscar la vía y el portal.
 *
 * @param {string|null} direccion - Dirección postal original.
 * @returns {string} Dirección simplificada lista para consulta geográfica.
 */
function simplificarDireccionParaBusqueda(direccion) {
  const texto = limpiar(String(direccion ?? '')) || '';

  return texto
    // Suprime sufijos de planta/piso/local al final de la cadena (en catalán o castellano)
    .replace(
      /\s+(?:baixos?|bajos?|entresuelo|ático|àtic|atic|pis|bajo|baix|atico|local|principal|piso)(?:\s+[\wªº.-]+)*$/i,
      ''
    )
    .replace(/[,\s]+$/, '');
}

/**
 * Garantiza que el navegador Selenium tenga cargada la página `coordenadas-gps.com`,
 * haya aceptado el banner de cookies si aparece, haya inicializado el mapa (`gl_map`)
 * y haya silenciado `window.alert` para evitar bloqueos ante direcciones sin resultados.
 *
 * @param {import('selenium-webdriver').WebDriver} driver - Instancia activa de Selenium WebDriver.
 * @returns {Promise<void>}
 */
async function asegurarPaginaCoordenadasLista(driver) {
  let urlActual = '';
  try {
    urlActual = await driver.getCurrentUrl();
  } catch {}

  if (urlActual.startsWith(URL_COORDENADAS_GPS)) {
    const yaLista = await driver.executeScript(() =>
      Boolean(document.getElementById('address')) &&
      typeof window.gl_map === 'object' &&
      window.gl_map !== null &&
      !document.querySelector('.fc-consent-root')
    );
    if (yaLista) return;
  }

  await driver.get(URL_COORDENADAS_GPS);

  // Espera al aviso de Google Funding Choices («Consentir») si aparece de forma asíncrona.
  try {
    const botonConsentir = await driver.wait(
      until.elementLocated(By.css('button.fc-cta-consent')),
      5000
    );
    if (await botonConsentir.isDisplayed()) {
      await botonConsentir.click();
      await driver.wait(
        async () => !(await driver.executeScript(() => Boolean(document.querySelector('.fc-consent-root')))),
        5000
      );
      console.log('[GEOCODIFICACIÓN] Se pulsó «Consentir».');
    }
  } catch {
    console.log('[GEOCODIFICACIÓN] No apareció el aviso «Consentir» (consentimiento ya guardado).');
  }

  // Desplaza la vista al mapa/formulario para activar la inicialización diferida (gl_map).
  await driver.wait(until.elementLocated(By.id('address')), 15000);
  await driver.executeScript(() => {
    document.getElementById('map_canvas')?.scrollIntoView({ block: 'center' });
    document.getElementById('address')?.scrollIntoView({ block: 'center' });
  });

  await driver.wait(
    async () => driver.executeScript(() => {
      if (typeof window.gl_map === 'object' && window.gl_map !== null) return true;
      // Fuerza la inicialización si el script del sitio aún no la disparó por scroll
      if (typeof window.initializeMap === 'function' && !window.mapLoaded) {
        try {
          window.appeared = 1;
          if (window.geoloc === 0) window.geoloc = 2;
          window.initializeMap();
        } catch {}
      }
      return typeof window.gl_map === 'object' && window.gl_map !== null;
    }),
    10000
  );

  // Evita que alert("Error de geolocalización.") bloquee Selenium si una dirección no tiene resultados.
  await driver.executeScript(() => {
    if (!window.__alertSilenciado) {
      window.alert = msg => { window.__geoAlert = String(msg ?? ''); };
      window.__alertSilenciado = true;
    }
  });
}

/**
 * Busca las coordenadas de una dirección usando Selenium sobre `coordenadas-gps.com`.
 *
 * @param {import('selenium-webdriver').WebDriver} driver - Instancia activa de Selenium WebDriver.
 * @param {string|null} direccion - Dirección postal de la entidad.
 * @param {string|null} codigoPostal - Código postal de la entidad.
 * @param {string|null} municipio - Municipio de la entidad.
 * @param {string|null} provincia - Provincia de la entidad.
 * @returns {Promise<{latitud: number, longitud: number}|null>} Coordenadas obtenidas o `null` si no se encuentran.
 * @throws {Error} Propaga errores fatales de sesión desconectada de WebDriver para activar el respaldo.
 */
async function obtenerCoordenadas(
  driver,
  direccion,
  codigoPostal,
  municipio,
  provincia
) {
  if (!direccion || !municipio) {
    console.log(
      '[GEOCODIFICACIÓN] No se consulta: falta la dirección o el municipio.'
    );
    return null;
  }

  const direccionBusqueda =
    simplificarDireccionParaBusqueda(direccion);

  if (!direccionBusqueda) return null;

  const consulta = [
    direccionBusqueda,
    codigoPostal,
    municipio,
    provincia && normalizarTexto(provincia) !== normalizarTexto(municipio) ? provincia : null,
    'España'
  ].filter(Boolean).join(', ');

  try {
    console.log(`[GEOCODIFICACIÓN] Buscando con Selenium: ${consulta}`);
    await asegurarPaginaCoordenadasLista(driver);

    // Limpia coordenadas previas, fija la dirección exacta (con ç/acentos) y reinicia avisos.
    await driver.executeScript(texto => {
      window.__geoAlert = null;
      const latEl = document.getElementById('latitude');
      const lonEl = document.getElementById('longitude');
      if (latEl) latEl.value = '';
      if (lonEl) lonEl.value = '';
      const addrEl = document.getElementById('address');
      if (addrEl) {
        addrEl.value = texto;
        addrEl.dispatchEvent(new Event('input', { bubbles: true }));
        addrEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, consulta);

    // Localiza el botón de envío por texto insensible a mayúsculas (botón o input[type=submit])
    const boton = await driver.wait(
      until.elementLocated(By.xpath("//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]|//input[@type='submit' and contains(translate(@value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'obtener coordenadas gps')]")),
      15000
    );
    await boton.click();

    try {
      await driver.wait(async () => {
        const res = await driver.executeScript(() => ({
          lat: document.getElementById('latitude')?.value ?? '',
          lon: document.getElementById('longitude')?.value ?? '',
          err: window.__geoAlert
        }));
        return Boolean(res.err) || (res.lat !== '' && res.lon !== '');
      }, 8000);
    } catch {
      // Si la API no devuelve resultados a tiempo, los campos permanecen vacíos.
    }

    const valores = await driver.executeScript(() => ({
      lat: document.getElementById('latitude')?.value ?? '',
      lon: document.getElementById('longitude')?.value ?? '',
      err: window.__geoAlert ?? null
    }));
    const lat = Number(String(valores.lat).replace(',', '.'));
    const lon = Number(String(valores.lon).replace(',', '.'));

    if (!coordenadasValidas(lat, lon)) {
      const detalle = valores.err ? ` (${valores.err})` : '';
      console.log(`[GEOCODIFICACIÓN] Sin coordenadas válidas para: ${consulta}${detalle}`);
      return null;
    }

    return { latitud: lat, longitud: lon };

  } catch (error) {
    // Si la sesión de Chrome cayó, relanza el error para que el llamador cierre el driver y pase a CartoCiudad
    if (/invalid session id|session deleted|not connected to devtools|disconnected/i.test(error.message)) {
      throw error;
    }
    console.error(
      `[GEOCODIFICACIÓN] Error buscando "${consulta}": ${error.message}`
    );

    return null;
  }
}

/**
 * Crea e inicializa una instancia de Google Chrome controlada por Selenium WebDriver
 * con la geolocalización del navegador deshabilitada para evitar popups de permiso.
 *
 * @param {boolean} [headless=true] - Indica si el navegador se ejecuta en modo sin interfaz gráfica.
 * @returns {Promise<import('selenium-webdriver').WebDriver>} Driver de Chrome listo para usar.
 */
async function crearNavegadorSelenium(headless = true) {
  const opciones = new chrome.Options();
  opciones.addArguments(...(headless ? ['--headless=new'] : []), '--disable-dev-shm-usage', '--no-sandbox', '--log-level=3', '--deny-permission-prompts');
  opciones.setUserPreferences({
    'profile.default_content_setting_values.geolocation': 2,
    'profile.managed_default_content_settings.geolocation': 2
  });
  return new Builder().forBrowser('chrome').setChromeOptions(opciones).build();
}

/**
 * Completa `latitud` y `longitud` de las entidades pendientes intentando primero con Selenium
 * y recurriendo a la API HTTP de CartoCiudad como respaldo si Selenium falla o no devuelve resultado.
 * Registra cada reparación o aviso en `informe`.
 *
 * @param {Array<Object>} entidades - Entidades que carecen de latitud o longitud.
 * @param {Object} informe - Objeto acumulador de resumen, reparaciones y avisos.
 * @param {boolean} [headless=true] - Modo sin interfaz gráfica para el navegador Selenium.
 * @returns {Promise<void>}
 */
async function completarCoordenadas(entidades, informe, headless = true) {
  let obtenidas = 0;
  let noObtenidas = 0;
  let indice = 0;
  let driver;

  if (entidades.length === 0) {
    informe.resumen.coordenadas_obtenidas = 0;
    informe.resumen.coordenadas_no_obtenidas = 0;
    return;
  }

  let seleniumDisponible = true;

  async function trabajador() {
    while (indice < entidades.length) {
      const entidad = entidades[indice++];

      // El XML no proporciona coordenadas; se buscan con Selenium y respaldo HTTP en CartoCiudad.
      let resultado = null;
      if (seleniumDisponible && driver) {
        try {
          resultado = await obtenerCoordenadas(
            driver,
            entidad.direccion,
            entidad.codigo_postal,
            entidad.en_localidad?.nombre,
            entidad.en_localidad?.en_provincia?.nombre
          );
          // Si Selenium devuelve null, se desactiva para el resto del lote y se cede al respaldo HTTP
          if (!resultado) {
            seleniumDisponible = false;
            try { await driver.quit(); } catch {}
            driver = null;
          }
        } catch (error) {
          console.error(`[GEOCODIFICACIÓN] Selenium no disponible; se usa respaldo HTTP CartoCiudad: ${error.message}`);
          seleniumDisponible = false;
          try { await driver.quit(); } catch {}
          driver = null;
        }
      }

      if (!resultado) {
        resultado = await obtenerCoordenadasCartoCiudad(
          entidad.direccion,
          entidad.codigo_postal,
          entidad.en_localidad?.nombre,
          entidad.en_localidad?.en_provincia?.nombre
        );
      }

      if (resultado) {
        entidad.latitud = resultado.latitud;
        entidad.longitud = resultado.longitud;
        obtenidas++;

        informe.reparados.push({
          id: entidad.cod_entidad.replace(/^CAT:/, ''),
          campo: 'latitud_longitud',
          categoria: 'faltante',
          antes: null,
          despues: `${resultado.latitud}, ${resultado.longitud}`,
          motivo: resultado.fuente === 'cartociudad'
            ? 'El XML no incluye coordenadas; obtenidas mediante geocodificación HTTP (CartoCiudad).'
            : 'El XML no incluye coordenadas; obtenidas mediante geocodificación con Selenium (coordenadas-gps.com).'
        });
      } else {
        // Si no se encuentra, las coordenadas siguen siendo null.
        entidad.latitud = null;
        entidad.longitud = null;
        noObtenidas++;

        informe.avisos.push({
          id: entidad.cod_entidad,
          campo: 'latitud_longitud',
          categoria: 'servicio_externo',
          mensaje: 'No se han podido obtener las coordenadas de la dirección.'
        });
      }
    }
  }

  try {
    driver = await crearNavegadorSelenium(headless);
  } catch {
    seleniumDisponible = false;
    driver = null;
  }
  try {
    // Una sola sesión y consultas secuenciales para reutilizar el navegador.
    await trabajador();
  } finally {
    if (driver) await driver.quit().catch(() => {});
  }

  informe.resumen.coordenadas_obtenidas = obtenidas;
  informe.resumen.coordenadas_no_obtenidas = noObtenidas;

  informe.resumen.con_reparaciones = new Set(
    informe.reparados.map(reparacion => reparacion.id).filter(Boolean)
  ).size;

  informe.resumen.con_avisos = new Set(
    informe.avisos.map(aviso => aviso.id).filter(Boolean)
  ).size;
}

/**
 * Realiza geocodificación inversa en `coordenadas-gps.com` mediante Selenium para extraer
 * un código postal de 5 dígitos cuyo prefijo coincida con `codigoProvincia`.
 *
 * @param {import('selenium-webdriver').WebDriver} driver - Instancia activa de Selenium WebDriver.
 * @param {number} latitud - Latitud en grados decimales.
 * @param {number} longitud - Longitud en grados decimales.
 * @param {string|number} codigoProvincia - Código de provincia de 2 dígitos esperado.
 * @returns {Promise<string|null>} Código postal compatible con la provincia o `null` si no se halla.
 */
async function obtenerCodigoPostalSelenium(driver, latitud, longitud, codigoProvincia) {
  await asegurarPaginaCoordenadasLista(driver);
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

  // Botón específico de geocodificación inversa (lat/lon -> dirección) en coordenadas-gps.com
  const boton = await driver.wait(
    until.elementLocated(By.css('button[onclick="codeLatLng(1)"]')),
    10000
  );
  await driver.executeScript(
    'arguments[0].scrollIntoView({ block: "center" }); arguments[0].click();',
    boton
  );

  await driver.wait(async () => {
    const estado = await driver.executeScript(() => ({
      addr: document.getElementById('address')?.value ?? '',
      geo: document.getElementById('geocodedAddress')?.textContent ?? '',
      err: window.__geoAlert
    }));
    return Boolean(estado.err) || estado.addr.trim() !== '' || estado.geo.trim() !== '';
  }, 8000).catch(() => false);

  const texto = await driver.executeScript(() =>
    [
      document.getElementById('address')?.value ?? '',
      document.getElementById('geocodedAddress')?.textContent ?? ''
    ].join(' ')
  );
  const provincia = String(codigoProvincia ?? '');
  // Extrae todos los números de 5 dígitos (\b\d{5}\b) y devuelve el primero acorde con la provincia
  return [...new Set(texto.match(/\b\d{5}\b/g) ?? [])]
    .find(cp => cp.slice(0, 2) === provincia) ?? null;
}

/**
 * Intenta recuperar el código postal de entidades que ya disponen de coordenadas válidas
 * pero tienen un CP ausente o incompatible con su provincia, usando Selenium y CartoCiudad.
 *
 * @param {Array<Object>} entidades - Lista completa de entidades extraídas.
 * @param {Object} informe - Objeto acumulador de resumen, reparaciones y avisos.
 * @param {boolean} [headless=true] - Modo sin interfaz gráfica para Selenium.
 * @returns {Promise<void>}
 */
async function completarCodigosPostalesDesdeCoordenadas(entidades, informe, headless = true) {
  const pendientes = entidades.filter(entidad =>
    (!/^\d{5}$/.test(String(entidad.codigo_postal ?? '')) ||
      String(entidad.codigo_postal).slice(0, 2) !== String(entidad.en_localidad?.en_provincia?.codigo ?? '')) &&
    Number.isFinite(entidad.latitud) && Number.isFinite(entidad.longitud)
  );
  if (!pendientes.length) return;

  console.log(`\nIntentando recuperar CP para ${pendientes.length} entidad(es) con CP ausente o incompatible...`);
  let seleniumDisponible = true;
  let driver = null;
  try {
    driver = await crearNavegadorSelenium(headless);
  } catch {
    seleniumDisponible = false;
  }

  try {
    for (const entidad of pendientes) {
      const id = entidad.cod_entidad.replace(/^CAT:/, '');
      const provincia = entidad.en_localidad?.en_provincia?.codigo ?? '';
      try {
        let cpFinal = null;
        let fuenteCp = 'selenium';
        if (seleniumDisponible && driver) {
          try {
            cpFinal = await obtenerCodigoPostalSelenium(driver, entidad.latitud, entidad.longitud, provincia);
          } catch {
            seleniumDisponible = false;
            try { await driver.quit(); } catch {}
            driver = null;
          }
        }
        if (!cpFinal) {
          cpFinal = await obtenerCodigoPostalCartoCiudad(entidad.latitud, entidad.longitud, provincia);
          fuenteCp = 'cartociudad';
        }

        if (!cpFinal) {
          informe.avisos.push({
            id: entidad.cod_entidad,
            campo: 'codigo_postal',
            categoria: 'servicio_externo',
            mensaje: 'La búsqueda inversa no devolvió un CP verificable para la provincia esperada.'
          });
          continue;
        }

        entidad.codigo_postal = cpFinal;
        informe.reparados.push({
          id,
          campo: 'codigo_postal',
          categoria: 'faltante',
          antes: null,
          despues: cpFinal,
          motivo: fuenteCp === 'cartociudad'
            ? 'Recuperado mediante geocodificación inversa HTTP (CartoCiudad) a partir de las coordenadas; provincia verificada.'
            : 'Recuperado mediante Selenium en coordenadas-gps.com a partir de las coordenadas; provincia verificada.'
        });
      } catch (error) {
        informe.avisos.push({
          id: entidad.cod_entidad,
          campo: 'codigo_postal',
          categoria: 'servicio_externo',
          mensaje: `No se pudo recuperar el CP: ${error.message}`
        });
      }
    }
  } finally {
    if (driver) await driver.quit().catch(() => {});
  }

  informe.resumen.con_reparaciones = new Set(
    informe.reparados.map(reparacion => reparacion.id).filter(Boolean)
  ).size;

  informe.resumen.con_avisos = new Set(
    informe.avisos.map(aviso => aviso.id).filter(Boolean)
  ).size;
}
// ==========================================
// 3B. CLASIFICACIÓN DE ÁMBITO CON IA
// ==========================================

/** Endpoint público sin clave usado como último respaldo para clasificación con IA. */
const URL_IA_POLLINATIONS = 'https://text.pollinations.ai/openai';
/** Ruta al archivo `.env` en la raíz del repositorio para leer claves de API locales. */
const RUTA_ENV = path.join(__dirname, '..', '..', '.env');

/**
 * Obtiene el valor de una variable de configuración primero desde `process.env`
 * y, si no está definida, leyendo el archivo `.env` de la raíz del proyecto.
 *
 * @param {string} nombre - Nombre de la variable (p. ej. `GEMINI_API_KEY`).
 * @returns {string} Valor de la variable o cadena vacía si no se encuentra.
 */
function leerVariableConfig(nombre) {
  const deEnv = (process.env[nombre] ?? '').trim();
  if (deEnv) return deEnv;
  try {
    if (!fs.existsSync(RUTA_ENV)) return '';
    for (const linea of fs.readFileSync(RUTA_ENV, 'utf8').split(/\r?\n/)) {
      // Captura pares CLAVE=VALOR ignorando espacios alrededor del signo igual
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
      if (m && !linea.trim().startsWith('#') && m[1] === nombre) {
        // Elimina comillas simples o dobles envolventes si las hubiera
        return m[2].replace(/^(['"])(.*)\1$/, '$2').trim();
      }
    }
  } catch {}
  return '';
}

/**
 * Determina el nombre legible del proveedor de IA activo según las claves configuradas,
 * siguiendo el orden de prioridad: Gemini > Groq > OpenAI > Pollinations.ai.
 *
 * @returns {'Gemini'|'Groq'|'OpenAI'|'Pollinations.ai'} Nombre del proveedor seleccionado.
 */
function proveedorIAConfigurado() {
  if (leerVariableConfig('GEMINI_API_KEY')) return 'Gemini';
  if (leerVariableConfig('GROQ_API_KEY')) return 'Groq';
  if (leerVariableConfig('OPENAI_API_KEY')) return 'OpenAI';
  return 'Pollinations.ai';
}

/**
 * Catálogo cerrado de ámbitos de actuación permitidos por el esquema común.
 *
 * @type {string[]}
 */
const AMBITOS_VALIDOS = [
  'MAYORES',
  'DISCAPACIDAD',
  'SALUD_MENTAL',
  'INFANCIA_Y_JUVENTUD',
  'MUJER',
  'MIGRACION',
  'INCLUSION_SOCIAL',
  'EDUCACION_Y_FORMACION',
  'EMPLEO_E_INSERCION_LABORAL',
  'SALUD_Y_ATENCION_SOCIOSANITARIA',
  'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  'CULTURA_Y_DESARROLLO_COMUNITARIO'
];
/** Conjunto para validación en tiempo O(1) de los ámbitos devueltos por la IA o el origen. */
const SET_AMBITOS_VALIDOS = new Set(AMBITOS_VALIDOS);

/**
 * Extrae y parsea el primer array JSON presente en la respuesta textual de un modelo de IA,
 * limpiando posibles bloques Markdown (` ```json ... ``` `).
 *
 * @param {string|null|undefined} texto - Respuesta en bruto del proveedor de IA.
 * @returns {Array<Object>} Array JSON parseado.
 * @throws {Error} Si la respuesta no contiene corchetes de array JSON o el JSON es inválido.
 */
function extraerJsonArray(texto) {
  const limpio = String(texto ?? '')
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  const inicio = limpio.indexOf('[');
  const fin = limpio.lastIndexOf(']');
  if (inicio === -1 || fin === -1 || fin < inicio) {
    throw new Error('La respuesta de la IA no contiene un array JSON.');
  }
  return JSON.parse(limpio.slice(inicio, fin + 1));
}

/**
 * Envía un prompt de clasificación al proveedor de IA configurado (Gemini con esquema JSON estricto,
 * o API compatible con OpenAI para Groq/OpenAI/Pollinations).
 *
 * @param {string} prompt - Instrucciones y lote de entidades serializadas.
 * @returns {Promise<{proveedor: string, contenido: string|undefined}>} Respuesta textual del modelo.
 * @throws {Error} Si la petición HTTP falla o excede el tiempo límite de 45 segundos.
 */
async function llamarProveedorIA(prompt) {
  const geminiKey = leerVariableConfig('GEMINI_API_KEY');
  if (geminiKey) {
    console.log('[IA ÁMBITO] Enviando petición a Gemini...');
    const resp = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  id: { type: 'STRING' },
                  ambito: { type: 'STRING', enum: AMBITOS_VALIDOS }
                },
                required: ['id', 'ambito']
              }
            }
          }
        }),
        signal: AbortSignal.timeout(45000)
      }
    );
    if (!resp.ok) {
      const detalle = await resp.text();
      throw new Error(`Gemini HTTP ${resp.status} ${resp.statusText}: ${detalle.slice(0, 1000)}`);
    }
    const data = await resp.json();
    return {
      proveedor: 'Gemini',
      contenido: data?.candidates?.[0]?.content?.parts?.[0]?.text
    };
  }

  // Selección en cascada para proveedores compatibles con el formato Chat Completions de OpenAI
  const groqKey = leerVariableConfig('GROQ_API_KEY');
  const openaiKey = leerVariableConfig('OPENAI_API_KEY');
  const endpoint = groqKey
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : openaiKey
      ? 'https://api.openai.com/v1/chat/completions'
      : URL_IA_POLLINATIONS;
  const apiKey = groqKey || openaiKey;
  const modelo = groqKey ? 'llama-3.3-70b-versatile' : openaiKey ? 'gpt-4o-mini' : 'openai-fast';
  const proveedor = groqKey ? 'Groq' : openaiKey ? 'OpenAI' : 'Pollinations.ai';
  console.log(`[IA ÁMBITO] Enviando petición a ${proveedor}...`);

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelo,
      temperature: 0,
      messages: [{ role: 'user', content: prompt }]
    }),
    signal: AbortSignal.timeout(45000)
  });

  if (!resp.ok) throw new Error(`${proveedor} HTTP ${resp.status} ${resp.statusText}`);
  const data = await resp.json();
  return {
    proveedor,
    contenido: data?.choices?.[0]?.message?.content
  };
}

/**
 * Clasifica un lote de entidades asignando a cada una un ámbito válido de `AMBITOS_VALIDOS`
 * mediante IA, con hasta 3 reintentos y espera progresiva ante errores transitorios.
 *
 * @param {Array<{id: string, nombre: string, actividad?: string}>} lote - Lote de entidades a clasificar.
 * @param {Object} [opciones={}] - Opciones de clasificación.
 * @param {string} [opciones.region] - Si es `'Canarias'`, adapta el prompt para usar también contexto de actividad.
 * @returns {Promise<Map<string, string|null>>} Mapa `cod_entidad -> ambito` (o `null` si el valor no es válido).
 * @throws {Error} Si todos los reintentos fallan o ocurre un error HTTP no recuperable (400, 401, 403, 404, 429).
 */
async function clasificarAmbitosLote(lote, opciones = {}) {
  const paraCanarias = opciones.region === 'Canarias';
  const prompt = [
    paraCanarias
      ? 'Eres un clasificador de ONGD y asociaciones de Canarias.'
      : 'Eres un clasificador de entidades (ONGD y asociaciones de Cataluña).',
    `Asigna a cada entidad exactamente UNO de estos ámbitos: ${AMBITOS_VALIDOS.join(', ')}.`,
    paraCanarias
      ? 'Clasifica basándote en el nombre y el contexto de actividad declarado. No inventes actividades. Si el ámbito no se puede determinar con esos datos, no incluyas esa entidad en la respuesta. No devuelvas valores fuera de la lista.'
      : 'Clasifica basándote en el nombre de la entidad. Usa CULTURA_Y_DESARROLLO_COMUNITARIO o INCLUSION_SOCIAL si el nombre indica cooperación o solidaridad general. No devuelvas valores fuera de la lista.',
    'Responde ÚNICAMENTE con un array JSON válido con el formato [{"id":"...","ambito":"..."}].',
    '',
    'Entidades:',
    JSON.stringify(lote)
  ].join('\n');

  let ultimoError = null;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      if (intento > 1) console.log(`[IA ÁMBITO] Reintento ${intento}/3...`);
      const { contenido } = await llamarProveedorIA(prompt);
      const lista = extraerJsonArray(contenido);

      const mapa = new Map();
      for (const item of lista) {
        if (!item || typeof item.id !== 'string') continue;
        const val = typeof item.ambito === 'string' ? item.ambito.trim().toUpperCase() : null;
        mapa.set(item.id, SET_AMBITOS_VALIDOS.has(val) ? val : null);
      }
      return mapa;
    } catch (error) {
      ultimoError = error;
      console.error(`[IA ÁMBITO] Intento ${intento}/3 fallido: ${error.message}`);
      // No reintenta errores definitivos de petición/autenticación/cuota
      if (/HTTP (?:400|401|403|404|429)\b/i.test(error.message)) break;
      if (intento < 3) {
        await new Promise(r => setTimeout(r, 1500 * intento));
      }
    }
  }

  throw ultimoError;
}

/**
 * Completa el campo `ambito` de las entidades pendientes procesándolas en lotes de 25
 * mediante IA y registrando las reparaciones o avisos resultantes en `informe`.
 *
 * @param {Array<Object>} entidades - Entidades cuyo `ambito` aún es `null`.
 * @param {Object} informe - Objeto acumulador de resumen, reparaciones y avisos.
 * @returns {Promise<void>}
 */
async function completarAmbitos(entidades, informe) {
  if (entidades.length === 0) {
    informe.resumen.ambitos_obtenidos = 0;
    informe.resumen.ambitos_no_obtenidos = 0;
    return;
  }

  const TAM_LOTE = 25;
  const resultadosPorId = new Map();

  for (let i = 0; i < entidades.length; i += TAM_LOTE) {
    const loteEntidades = entidades.slice(i, i + TAM_LOTE);
    const lotePayload = loteEntidades.map(e => ({
      id: e.cod_entidad,
      nombre: e.nombre
    }));

    console.log(
      `[IA ÁMBITO] Clasificando lote ${Math.floor(i / TAM_LOTE) + 1}/${Math.ceil(entidades.length / TAM_LOTE)} (${lotePayload.length} entidades) con ${proveedorIAConfigurado()}...`
    );

    try {
      const resultado = await clasificarAmbitosLote(lotePayload);
      for (const e of loteEntidades) {
        resultadosPorId.set(e.cod_entidad, resultado.get(e.cod_entidad) ?? null);
      }
    } catch (error) {
      console.error(`[IA ÁMBITO] Error en lote: ${error.message}`);
    }
  }

  let obtenidos = 0;
  let noObtenidos = 0;

  for (const entidad of entidades) {
    const ambito = SET_AMBITOS_VALIDOS.has(resultadosPorId.get(entidad.cod_entidad))
      ? resultadosPorId.get(entidad.cod_entidad)
      : null;

    if (ambito) {
      entidad.ambito = ambito;
      obtenidos++;

      informe.reparados.push({
        id: entidad.cod_entidad.replace(/^CAT:/, ''),
        campo: 'ambito',
        categoria: 'faltante',
        antes: null,
        despues: ambito,
        motivo: 'El XML no incluye ámbito; inferido mediante IA a partir del nombre y dentro de la lista de ámbitos permitidos.'
      });
    } else {
      entidad.ambito = null;
      noObtenidos++;

      informe.avisos.push({
        id: entidad.cod_entidad,
        campo: 'ambito',
        categoria: 'servicio_externo',
        mensaje: 'No se ha podido inferir el ámbito de la entidad mediante IA.'
      });
    }
  }

  informe.resumen.ambitos_obtenidos = obtenidos;
  informe.resumen.ambitos_no_obtenidos = noObtenidos;

  informe.resumen.con_reparaciones = new Set(
    informe.reparados.map(reparacion => reparacion.id).filter(Boolean)
  ).size;

  informe.resumen.con_avisos = new Set(
    informe.avisos.map(aviso => aviso.id).filter(Boolean)
  ).size;
}

// ==========================================
// 4. EXTRACCIÓN AL FORMATO COMÚN
// ==========================================

/** Prefijo identificador de fuente asignado a todas las entidades de Cataluña (`CAT:<id>`). */
const PREFIJO_FUENTE = 'CAT';

/** Ruta al diccionario CSV oficial de municipios de Cataluña. */
const RUTA_CSV_MUNICIPIOS = path.join(
  __dirname,
  'municipios_catalunya.csv'
);

/**
 * Función principal del extractor de Cataluña.
 * Parsea el XML de entrada (o recibe un array de registros ya parseado), valida y normaliza
 * cada entidad al formato común, enriquece coordenadas/CP (Selenium + CartoCiudad) y ámbito (IA),
 * filtra las entidades que sigan incompletas y genera el informe de calidad.
 *
 * @param {string|Array<Object>} entrada - Contenido XML en texto o lista de objetos `<entitat>`.
 * @param {Object} [opciones={}] - Opciones de ejecución.
 * @param {Map<string, Object>} [opciones.diccionario] - Diccionario de municipios pre-cargado (útil en tests).
 * @param {boolean} [opciones.geocodificar=true] - Si es `false`, omite la fase de geocodificación.
 * @param {boolean} [opciones.headless=true] - Ejecuta Chrome en modo headless durante la geocodificación.
 * @param {Function} [opciones.clasificarAmbitos] - Función inyectable para clasificar ámbitos (útil en tests).
 * @param {boolean} [opciones.clasificarAmbito=true] - Si es `false`, omite la clasificación de ámbito con IA.
 * @returns {Promise<{entidades: Array<Object>, informe: Object}>} Entidades válidas y su informe de extracción.
 * @throws {Error} Si la entrada está vacía o no contiene etiquetas `<entitat>` dentro de `<registre_ongd>`.
 */
async function extraerCAT(entrada, opciones = {}) {
  // Importación dinámica de utilidades ESM compartidas en `lib/`
  const libUrl = nombre =>
    pathToFileURL(
      path.join(__dirname, '..', '..', 'lib', nombre)
    ).href;

  const {
    procesarEmails,
    procesarTelefonos,
    procesarUrl,
    SEPARADOR
  } = await import(libUrl('contacto.mjs'));

  const {
    contarPorCategoria,
    posiblesDuplicados
  } = await import(libUrl('informe.mjs'));

  const {
    separarNombre,
    normalizarDireccion
  } = await import(libUrl('nombres.mjs'));

  const diccionario = opciones.diccionario ??
    cargarDiccionarioDesdeCSV(RUTA_CSV_MUNICIPIOS, true);

  let lista;
  if (Array.isArray(entrada)) {
    if (entrada.length === 0) {
      throw new Error('La lista de registros de Catalunya está vacía.');
    }
    lista = entrada;
  } else {
    if (!entrada || String(entrada).trim() === '') {
      throw new Error('El archivo XML está vacío.');
    }

    // `parseTagValue: false` evita conversiones automáticas (p. ej. perder ceros a la izquierda en CP)
    const parsed = new XMLParser({
      ignoreAttributes: false,
      parseTagValue: false,
      trimValues: true
    }).parse(entrada);

    const bruto = parsed?.registre_ongd?.entitat;

    if (bruto === undefined) {
      throw new Error(
        'No se encontraron etiquetas <entitat> dentro de <registre_ongd>.'
      );
    }

    lista = Array.isArray(bruto) ? bruto : [bruto];
  }

  const informe = {
    fuente: 'Catalunya',

    resumen: {
      leidos: lista.length,
      cargados: 0,
      rechazados: 0,
      duplicados: 0,
      con_reparaciones: 0,
      con_avisos: 0,
      coordenadas_obtenidas: 0,
      coordenadas_no_obtenidas: 0
    },

    rechazados: [],
    duplicados: [],
    reparados: [],
    avisos: [],

    sin_dato_en_origen: {
      ambito: lista.length,
      latitud_longitud: lista.length
    }
  };

  const entidades = [];
  // Mapa `id -> { firma, fila }` para detectar registros duplicados idénticos o en conflicto
  const vistos = new Map();

  lista.forEach((item, indice) => {
    const fila = indice + 1;
    let id = limpiar(item.n_mero_registre);

    const reparados = [];
    const avisos = [];

    /** Registra una reparación automática aplicada sobre un campo del registro actual. */
    const reparar = (
      campo,
      antes,
      despues,
      motivo,
      categoria = 'formato'
    ) => reparados.push({
      fila,
      id,
      campo,
      categoria,
      antes,
      despues,
      motivo
    });

    /** Registra un aviso no bloqueante sobre el registro actual. */
    const avisar = (
      campo,
      mensaje,
      categoria = 'formato'
    ) => avisos.push({
      fila,
      id,
      campo,
      categoria,
      mensaje
    });

    /** Descarta el registro actual y añade el motivo al listado de rechazados del informe. */
    const rechazar = (
      campo,
      motivo,
      categoria = 'faltante'
    ) => informe.rechazados.push({
      fila,
      id,
      campo,
      categoria,
      motivo
    });

    if (!id) {
      return rechazar(
        'n_mero_registre',
        'Falta el número de registro.'
      );
    }

    // Detecta separadores de miles con punto (p. ej. "1.234") y los elimina
    if (/^\d{1,3}(?:\.\d{3})+$/.test(id)) {
      const limpio = id.replace(/\./g, '');

      reparar(
        'n_mero_registre',
        id,
        limpio,
        'Separador de miles eliminado del número de registro.'
      );

      id = limpio;

    } else if (!/^\d+$/.test(id)) {
      avisar(
        'n_mero_registre',
        `El número de registro no es numérico: "${id}".`,
        'formato'
      );
    }

    const firma = JSON.stringify(item);

    if (vistos.has(id)) {
      const previo = vistos.get(id);

      informe.duplicados.push({
        fila,
        id,
        nombre: limpiar(item.nom_de_l_entitat) || null,
        fila_original: previo.fila,
        categoria: 'duplicado',
        tipo: previo.firma === firma ? 'idéntico' : 'conflicto',
        accion: `Se conserva la primera aparición (fila ${previo.fila}).`
      });

      informe.resumen.duplicados++;
      return;
    }

    vistos.set(id, { firma, fila });

    // Nombre de la entidad.
    const nombreOrigen = limpiar(item.nom_de_l_entitat);
    const nombre = separarNombre(nombreOrigen);

    if (nombre !== nombreOrigen) {
      reparar(
        'nom_de_l_entitat',
        nombreOrigen,
        nombre,
        'Nombre pegado en el origen: espacios restaurados y erratas corregidas (lib/correcciones.json).'
      );
    }

    if (!nombre) {
      return rechazar(
        'nom_de_l_entitat',
        'El nombre de la entidad está vacío.'
      );
    }

    // Código postal: repara espacios internos ("08 001") o ceros iniciales perdidos ("8001" -> "08001").
    let cp = limpiar(item.codi_postal);

    if (cp && /^\d{2}\s?\d{3}$|^\d{4}$/.test(cp)) {
      const arreglado = cp.replace(/\s/g, '').padStart(5, '0');

      if (arreglado !== cp) {
        reparar(
          'codi_postal',
          cp,
          arreglado,
          /^\d{4}$/.test(cp)
            ? 'Código postal de 4 dígitos: se añade el cero inicial.'
            : 'Espacio interno eliminado.'
        );
      }

      cp = arreglado;
    }

    if (!cp) {
      avisar(
        'codi_postal',
        'La entidad no tiene código postal en el origen.',
        'faltante'
      );
    }

    // Municipio y provincia: busca en el diccionario oficial probando variantes de artículo.
    const municipioOrigen = limpiar(item.municipi);
    let info = null;

    for (const v of variantesMunicipio(municipioOrigen)) {
      const clave = normalizarClaveMunicipio(v);

      if (clave && diccionario.has(clave)) {
        info = diccionario.get(clave);
        break;
      }
    }

    if (!info) {
      return rechazar(
        'municipi',
        municipioOrigen
          ? `Municipio sin correspondencia en la tabla oficial (no se inventa el código INE): "${municipioOrigen}".`
          : 'El municipio está vacío.',
        municipioOrigen ? 'semantico' : 'faltante'
      );
    }

    // Si el CP no tiene 5 dígitos o su prefijo no corresponde con la provincia del municipio, se anula para recuperarlo por coordenadas
    if (cp && (!/^\d{5}$/.test(cp) || !TABLA_PROVINCIAS_CP[cp.slice(0, 2)] || cp.slice(0, 2) !== info.p_codigo)) {
      avisar('codi_postal', `El CP de origen "${cp}" tiene formato, rango o provincia incompatible; se intentará recuperar con Selenium.`, 'semantico');
      cp = null;
    }
    // Dirección.
    const direccionOrigen = limpiar(item.adre_a);
    const direccion = normalizarDireccion(direccionOrigen) || null;

    if (direccionOrigen && direccion !== direccionOrigen) {
      reparar(
        'adre_a',
        direccionOrigen,
        direccion,
        'Dirección pegada en el origen: espacios, coma antes del número y erratas corregidas (lib/correcciones.json).'
      );
    }

    if (!direccionOrigen) {
      avisar(
        'adre_a',
        'La entidad no tiene dirección en el origen. direccion = null.',
        'faltante'
      );
    }

    // Contacto, teléfonos y correo.
    const tel = procesarTelefonos(
      (item.tel_fon ?? '') +
      (item.tel_fon_m_bil ? '\n' + item.tel_fon_m_bil : '')
    );

    const mail = procesarEmails(item.correu_electr_nic);

    for (const [campo, res] of [
      ['tel_fon', tel],
      ['correu_electr_nic', mail]
    ]) {
      if (res.estado === 'reparado') {
        reparar(
          campo,
          res.original.trim(),
          res.valor,
          'Valor no válido reparado; el resultado es válido.'
        );
      }

      if (res.estado === 'conservado') {
        avisar(
          campo,
          `No se puede reparar: se conserva el original "${res.valor}".`
        );
      }
    }

    const contactos = [tel.valor, mail.valor].filter(Boolean);

    // Web.
    const web = procesarUrl(item.web);

    if (web.estado === 'reparado') {
      reparar(
        'web',
        web.original.trim(),
        web.valor,
        'URL reparada; el resultado es válido.'
      );
    }

    if (web.estado === 'conservado') {
      avisar(
        'web',
        `No se puede reparar: se conserva el original "${web.valor}".`
      );
    }

    // Entidad.
    const ambitoOrigen = limpiar(item.ambito)?.toUpperCase() ?? null;
    const ambitoInicial = ambitoOrigen && SET_AMBITOS_VALIDOS.has(ambitoOrigen) ? ambitoOrigen : null;
    const latOrigen = item.latitud !== undefined && item.latitud !== null && String(item.latitud).trim() !== '' ? Number(String(item.latitud).replace(',', '.')) : null;
    const lonOrigen = item.longitud !== undefined && item.longitud !== null && String(item.longitud).trim() !== '' ? Number(String(item.longitud).replace(',', '.')) : null;
    const latInicial = Number.isFinite(latOrigen) && latOrigen >= -90 && latOrigen <= 90 ? latOrigen : null;
    const lonInicial = Number.isFinite(lonOrigen) && lonOrigen >= -180 && lonOrigen <= 180 ? lonOrigen : null;

    entidades.push({
      cod_entidad: `${PREFIJO_FUENTE}:${id}`,
      nombre,
      ambito: ambitoInicial,
      direccion,
      codigo_postal: cp,

      // El XML no incluye coordenadas.
      // Se completarán mediante Selenium.
      longitud: lonInicial,
      latitud: latInicial,

      descripcion: limpiar(item.naturalesa),
      contacto: contactos.length ? contactos.join(SEPARADOR) : null,
      url: web.valor,

      en_localidad: {
        codigo: info.l_codigo,
        nombre: info.l_nombre,

        en_provincia: {
          codigo: info.p_codigo,
          nombre: info.p_nombre
        }
      }
    });

    if (reparados.length) {
      informe.reparados.push(...reparados);
      informe.resumen.con_reparaciones++;
    }

    if (avisos.length) {
      informe.avisos.push(
        ...avisos.map(aviso => ({
          ...aviso,
          id: `${PREFIJO_FUENTE}:${id}`
        }))
      );

      informe.resumen.con_avisos++;
    }
  });

  // ==========================================
  // 5. GEOCODIFICACIÓN DE LAS ENTIDADES
  // ==========================================

  const pendientesCoordenadas = entidades.filter(
    entidad => entidad.latitud === null || entidad.longitud === null
  );

  if (opciones.geocodificar === false) {
    informe.resumen.coordenadas_obtenidas = entidades.length - pendientesCoordenadas.length;
    informe.resumen.coordenadas_no_obtenidas = pendientesCoordenadas.length;
  } else if (pendientesCoordenadas.length > 0) {
    console.log('\nIniciando geocodificación con Selenium y coordenadas-gps.com...');
    await completarCoordenadas(pendientesCoordenadas, informe, opciones.headless ?? true);
    informe.resumen.coordenadas_obtenidas = entidades.filter(e => e.latitud !== null && e.longitud !== null).length;
    informe.resumen.coordenadas_no_obtenidas = entidades.filter(e => e.latitud === null || e.longitud === null).length;
    await completarCodigosPostalesDesdeCoordenadas(entidades, informe, opciones.headless ?? true);
    console.log(`Coordenadas obtenidas: ${informe.resumen.coordenadas_obtenidas}`);
    console.log(`Coordenadas no obtenidas: ${informe.resumen.coordenadas_no_obtenidas}`);
  } else {
    informe.resumen.coordenadas_obtenidas = entidades.length;
    informe.resumen.coordenadas_no_obtenidas = 0;
    await completarCodigosPostalesDesdeCoordenadas(entidades, informe, opciones.headless ?? true);
  }

  // ==========================================
  // 5B. CLASIFICACIÓN DE ÁMBITO CON IA
  // ==========================================

  const pendientesAmbito = entidades.filter(entidad => !entidad.ambito);
  if (pendientesAmbito.length === 0) {
    informe.resumen.ambitos_obtenidos = entidades.length;
    informe.resumen.ambitos_no_obtenidos = 0;
  } else if (typeof opciones.clasificarAmbitos === 'function') {
    const mapaAmbitos = await opciones.clasificarAmbitos(pendientesAmbito);
    for (const entidad of pendientesAmbito) {
      const val = mapaAmbitos?.get?.(entidad.cod_entidad) ?? null;
      if (SET_AMBITOS_VALIDOS.has(val)) entidad.ambito = val;
    }
    informe.resumen.ambitos_obtenidos = entidades.filter(e => Boolean(e.ambito)).length;
    informe.resumen.ambitos_no_obtenidos = entidades.filter(e => !e.ambito).length;
  } else if (opciones.clasificarAmbito === false) {
    informe.resumen.ambitos_obtenidos = entidades.filter(e => Boolean(e.ambito)).length;
    informe.resumen.ambitos_no_obtenidos = entidades.filter(e => !e.ambito).length;
  } else {
    console.log(`\nIniciando clasificación de ámbito con IA (${proveedorIAConfigurado()})...`);
    await completarAmbitos(pendientesAmbito, informe);
    informe.resumen.ambitos_obtenidos = entidades.filter(e => Boolean(e.ambito)).length;
    informe.resumen.ambitos_no_obtenidos = entidades.filter(e => !e.ambito).length;
    console.log(`Ámbitos obtenidos: ${informe.resumen.ambitos_obtenidos}`);
    console.log(`Ámbitos no obtenidos: ${informe.resumen.ambitos_no_obtenidos}`);
  }

  // ==========================================
  // 5C. RECHAZO DE ENTIDADES INCOMPLETAS TRAS PROCESAMIENTO
  // ==========================================

  /** Comprueba si un valor escalar está ausente o es una cadena en blanco. */
  const esVacio = v =>
    v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

  const entidadesCompletas = [];
  let rechazadasPost = 0;

  // Filtro final de integridad: ninguna entidad sin campos obligatorios completos pasa al resultado
  for (const entidad of entidades) {
    const idRaw = entidad.cod_entidad ? entidad.cod_entidad.replace(/^CAT:/, '') : '';
    const faltantes = [];

    if (esVacio(entidad.cod_entidad) || esVacio(idRaw)) faltantes.push('id');
    if (esVacio(entidad.nombre)) faltantes.push('nombre');
    if (esVacio(entidad.ambito)) faltantes.push('ambito');
    if (esVacio(entidad.direccion)) faltantes.push('direccion');
    if (esVacio(entidad.codigo_postal)) faltantes.push('codigo_postal');
    if (esVacio(entidad.latitud) || !Number.isFinite(entidad.latitud)) faltantes.push('latitud');
    if (esVacio(entidad.longitud) || !Number.isFinite(entidad.longitud)) faltantes.push('longitud');
    if (
      esVacio(entidad.en_localidad?.codigo) ||
      esVacio(entidad.en_localidad?.nombre) ||
      esVacio(entidad.en_localidad?.en_provincia?.codigo) ||
      esVacio(entidad.en_localidad?.en_provincia?.nombre)
    ) {
      faltantes.push('localizacion');
    }

    if (faltantes.length > 0) {
      rechazadasPost++;
      informe.rechazados.push({
        id: idRaw || null,
        campo: faltantes.join(', '),
        categoria: 'faltante',
        motivo: `Entidad rechazada tras el procesamiento por tener campos obligatorios nulos o en blanco: ${faltantes.join(', ')}.`
      });
    } else {
      entidadesCompletas.push(entidad);
    }
  }

  entidades.splice(0, entidades.length, ...entidadesCompletas);
  if (rechazadasPost > 0) {
    console.log(`Rechazadas tras procesamiento por campos faltantes: ${rechazadasPost}`);
  }

  // ==========================================
  // 6. FINALIZACIÓN DEL INFORME
  // ==========================================

  informe.resumen.cargados = entidades.length;
  informe.resumen.rechazados = informe.rechazados.length;

  informe.sin_dato_en_origen.latitud_longitud =
    informe.resumen.coordenadas_no_obtenidas;
  informe.sin_dato_en_origen.ambito =
    informe.resumen.ambitos_no_obtenidos;

  posiblesDuplicados(entidades, informe);
  contarPorCategoria(informe);

  return { entidades, informe };
}

// ==========================================
// 7. USO DESDE CONSOLA
// ==========================================

/**
 * Punto de entrada interactivo por línea de comandos: solicita el nombre del archivo XML
 * ubicado en `data/input/`, ejecuta la extracción completa y guarda el JSON de entidades y su informe
 * en `data/output/catalunya/`.
 *
 * @returns {Promise<void>}
 */
async function ejecutarExtraccion() {
  const consola = readline.createInterface({
    input: stdin,
    output: stdout
  });

  try {
    const nombreIntroducido = (
      await consola.question(
        'Nombre del archivo XML que quieres convertir (por ejemplo, entidades.xml): '
      )
    ).trim();

    consola.close();

    if (!nombreIntroducido) {
      throw new Error('Debes indicar el nombre del archivo XML.');
    }

    const nombreXML = path.basename(nombreIntroducido);
    const nombreBase = path.parse(nombreXML).name;

    const raizProyecto = path.resolve(__dirname, '../..');
    const RUTA_XML = path.join(
      raizProyecto,
      'data/input',
      nombreXML.toLowerCase().endsWith('.xml')
        ? nombreXML
        : `${nombreXML}.xml`
    );

    const directorioSalida = path.join(raizProyecto, 'data/output/catalunya');
    fs.mkdirSync(directorioSalida, { recursive: true });
    const RUTA_JSON = path.join(
      directorioSalida,
      `${nombreBase}.json`
    );

    const RUTA_INFORME = path.join(
      directorioSalida,
      `${nombreBase}.informe.json`
    );

    if (!fs.existsSync(RUTA_XML)) {
      throw new Error(`No se encuentra el XML: '${RUTA_XML}'`);
    }

    const { entidades, informe } = await extraerCAT(
      fs.readFileSync(RUTA_XML, 'utf8')
    );

    fs.writeFileSync(
      RUTA_JSON,
      JSON.stringify(entidades, null, 2),
      'utf8'
    );

    fs.writeFileSync(
      RUTA_INFORME,
      JSON.stringify(informe, null, 2),
      'utf8'
    );

    const r = informe.resumen;

    console.log(
      `\nLeídas ${r.leidos}; cargadas ${r.cargados}; ` +
      `rechazadas ${r.rechazados}; duplicadas ${r.duplicados}; ` +
      `con reparaciones ${r.con_reparaciones}; con avisos ${r.con_avisos}.`
    );

    console.log(
      `Coordenadas obtenidas: ${r.coordenadas_obtenidas}; ` +
      `no obtenidas: ${r.coordenadas_no_obtenidas}.`
    );

    console.log(
      `Datos: '${RUTA_JSON}'\nInforme: '${RUTA_INFORME}'`
    );

  } catch (error) {
    consola.close();

    console.error('\nERROR DURANTE LA EXTRACCIÓN:');
    console.error(error.message);
    console.error('Proceso abortado. No se generó el archivo JSON.\n');

    process.exitCode = 1;
  }
}

// ==========================================
// 8. EXPORTACIONES
// ==========================================

module.exports = {
  extraerCAT,
  PREFIJO_FUENTE,
  normalizarClaveMunicipio,
  parsearCSV,
  obtenerCoordenadas,
  obtenerCodigoPostalSelenium,
  clasificarAmbitosLote
};

if (require.main === module) {
  ejecutarExtraccion();
}
