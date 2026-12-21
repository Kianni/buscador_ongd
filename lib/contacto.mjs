/**
 * @fileoverview Normalización y reparación de teléfonos, correos electrónicos y URLs,
 * común a todos los extractores (CAT, CV y CAN).
 *
 * Regla del proyecto: reparar SOLO si el resultado queda válido; si no, conservar
 * el original e informar en el reporte de incidencias.
 *
 * Cada función pública (`procesarEmails`, `procesarTelefonos`, `procesarUrl`)
 * devuelve un objeto `{ estado, valor, original }` donde `estado` es uno de:
 *   - `vacio`: el origen no trae dato (`valor = null`).
 *   - `marcador`: valor de relleno de la fuente, p. ej. `0` o `zero@gva.es` (`valor = null`).
 *   - `valido`: ya era válido (`valor = texto normalizado`).
 *   - `reparado`: era inválido y la reparación resulta válida (`valor = texto reparado`).
 *   - `conservado`: no se pudo reparar; se guarda el original limpiando solo espacios.
 *
 * Cuando un campo trae varios valores válidos se devuelven separados por `, `.
 */

import { readFileSync } from 'node:fs';

/** Diccionario de correcciones conocidas (erratas y dominios oficiales) cargado desde `lib/correcciones.json`. */
export const CORRECCIONES = JSON.parse(readFileSync(new URL('./correcciones.json', import.meta.url), 'utf8'));

/** Separador estándar empleado al unir múltiples valores válidos en un mismo campo. */
export const SEPARADOR = ', ';

/** Colapsa múltiples espacios en uno solo y recorta extremos. @param {*} texto @returns {string} */
const colapsar = texto => String(texto ?? '').replace(/\s+/g, ' ').trim();

/** Expresión regular para validar direcciones de correo electrónico normalizadas. */
export const EMAIL_VALIDO = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
/** Expresión regular para validar teléfonos españoles de 9 dígitos (6xx-9xx) o el 012. */
export const TELEFONO_VALIDO = /^([6-9]\d{8}|012)$/;
/** Valor centinela usado en la fuente CV para indicar ausencia de correo electrónico. */
const MARCADOR_EMAIL = 'zero@gva.es';
/** Valor centinela usado en las fuentes para indicar ausencia de teléfono. */
const MARCADOR_TELEFONO = '0';

/**
 * Dominios oficiales verificados manualmente en `lib/correcciones.json` (en minúsculas).
 * Sirven para dos reparaciones que no se pueden deducir solo del texto:
 *  - correo sin `@` donde el punto ocupa su lugar (`recepcion.muchamiel.grupocasaverde.com`).
 *  - dominio cortado en el origen (`comiteantisidavalenc` -> `comiteantisidavalencia.org`).
 */
export const DOMINIOS_CONOCIDOS = CORRECCIONES.dominios_conocidos.map(d => d.toLowerCase());

/**
 * Devuelve el dominio conocido que completa `dom` (coincidencia exacta, o bien `dom`
 * es un prefijo de al menos 8 caracteres con un único candidato), o `null` si no hay coincidencia única.
 *
 * @param {string} dom - Dominio candidato extraído del correo.
 * @returns {string|null} Dominio completo en minúsculas o `null`.
 */
function completarConocido(dom) {
  const bajo = dom.toLowerCase();
  if (DOMINIOS_CONOCIDOS.includes(bajo)) return bajo;
  if (bajo.length < 8) return null;
  const candidatos = DOMINIOS_CONOCIDOS.filter(k => k.startsWith(bajo));
  return candidatos.length === 1 ? candidatos[0] : null;
}

/** Lista compilada de erratas conocidas con su expresión regular y ámbito de aplicación. */
const ERRATAS = CORRECCIONES.erratas.map(e => ({ patron: new RegExp(e.buscar, 'gi'), por: e.por, aplica: e.aplica ?? ['correo', 'url'] }));

/**
 * Aplica las sustituciones de erratas conocidas definidas en `lib/correcciones.json`
 * para el ámbito indicado (`correo`, `url`, `nombre` o `direccion`), respetando
 * las mayúsculas originales (`Esglèsia` -> `Església`, `ESGLÈSIA` -> `ESGLÈSIA`).
 *
 * @param {string} texto - Texto de entrada.
 * @param {string} tipo - Ámbito de aplicación ('correo', 'url', 'nombre', 'direccion').
 * @returns {string} Texto con las erratas corregidas.
 */
export function aplicarErratas(texto, tipo) {
  return ERRATAS.filter(e => e.aplica.includes(tipo)).reduce((t, e) => t.replace(e.patron, m => {
    if (m === m.toUpperCase() && m.length > 1) return e.por.toUpperCase();
    return m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase() ? e.por[0].toUpperCase() + e.por.slice(1) : e.por;
  }), texto);
}

/** En la fuente CAT el autocorrector convirtió `c.` en `Carrer` dentro de correos y webs (`xteCarrercat` = `xtec.cat`). */
const CARRER = /Carrer/g;

/** TLDs de 3 o más letras sin punto perdido; se prueban antes que los cortos por menor ambigüedad. */
const TLD_LARGOS = ['info', 'coop', 'com', 'org', 'net', 'edu', 'gob', 'cat', 'ong', 'earth', 'store'];
/** TLDs cortos de 2 letras a los que se les pudo perder el punto. */
const TLD_CORTOS = ['es', 'eu', 'fr'];
/** Longitud mínima exigida para la raíz del dominio según el TLD (`edu` admite 2 letras, p. ej. `ub.edu`). */
const minimo = tld => (tld === 'edu' ? 2 : 3);
/** Dominios compuestos de segundo nivel a los que se les perdieron los puntos (p. ej. `orgco` -> `.org.co`). */
const COMPUESTOS = [['orgco', '.org.co'], ['comco', '.com.co'], ['orgar', '.org.ar'], ['orgmx', '.org.mx'], ['commx', '.com.mx'], ['orgbr', '.org.br']];

/**
 * Intenta restaurar el punto perdido antes del TLD en un dominio sin puntos
 * (por ejemplo `gmailcom` -> `gmail.com` o `fundacionimagoorgco` -> `fundacionimago.org.co`).
 *
 * @param {string} dominio - Dominio sin puntos.
 * @returns {string|null} Dominio con el punto restaurado o `null` si no aplica.
 */
function pegarSufijo(dominio) {
  const bajo = dominio.toLowerCase();
  if (bajo.includes('.')) return null;
  if (/^(gmail|hotmail|yahoo|outlook)(coom|comm)$/.test(bajo)) return `${bajo.slice(0, -4)}.com`;
  if (/^(gmail|hotmail|outlook)$/.test(bajo)) return `${dominio}.com`;
  for (const [pegado, punto] of COMPUESTOS) {
    if (bajo.endsWith(pegado) && bajo.length - pegado.length >= 3) return `${dominio.slice(0, dominio.length - pegado.length)}${punto}`;
  }
  for (const tld of [...TLD_LARGOS, ...TLD_CORTOS]) {
    if (bajo.length - tld.length >= minimo(tld) && bajo.endsWith(tld)) return `${dominio.slice(0, dominio.length - tld.length)}.${tld}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Correos
// ---------------------------------------------------------------------------

/**
 * Intenta reparar un único token de correo electrónico eliminando puntuación final,
 * corrigiendo dominios `.e` truncados, completando dominios conocidos o restaurando el punto del TLD.
 *
 * @param {string} token - Cadena con un posible correo electrónico.
 * @returns {string|null} Correo válido en minúsculas o `null` si no es reparable.
 */
function repararCorreo(token) {
  const limpio = token.replace(/[.,;:·]+$/, '');
  if (EMAIL_VALIDO.test(limpio)) return limpio.toLowerCase();
  const partes = limpio.split('@');
  if (partes.length !== 2) return null;
  let dom = partes[1].replace(/'/g, '');
  if (/\.e$/i.test(dom)) dom += 's';               // «.e» es un «.es» cortado
  dom = completarConocido(dom) ?? dom;
  const directo = `${partes[0]}@${dom}`;
  if (EMAIL_VALIDO.test(directo)) return directo.toLowerCase();
  const dominio = pegarSufijo(dom);
  const candidato = dominio ? `${partes[0]}@${dominio}` : null;
  return candidato && EMAIL_VALIDO.test(candidato) ? candidato.toLowerCase() : null;
}

/**
 * Separa varios correos concatenados sin espacio ni delimitador (p. ej. `a@yahooesb@yahooes`).
 * El fragmento entre dos `@` contiene el dominio del correo anterior y la parte local del siguiente;
 * se corta justo detrás de un TLD conocido (probando primero los de 3+ letras).
 *
 * @param {string} token - Token que contiene al menos dos símbolos `@`.
 * @returns {Array<string>|null} Lista de correos separados o `null` si no se puede segmentar.
 */
function separarPegados(token) {
  const trozos = token.split('@');
  if (trozos.length < 3) return null;
  const salida = [];
  let local = trozos[0];
  for (let i = 1; i < trozos.length; i++) {
    const medio = trozos[i];
    if (i === trozos.length - 1) { salida.push(`${local}@${medio}`); break; }
    let cortado = null;
    for (const tld of [...TLD_LARGOS, ...TLD_CORTOS]) {
      const pos = medio.toLowerCase().indexOf(tld);
      if (pos >= minimo(tld) && pos + tld.length < medio.length - 1) { cortado = [medio.slice(0, pos + tld.length), medio.slice(pos + tld.length)]; break; }
    }
    if (!cortado) return null;
    salida.push(`${local}@${cortado[0]}`);
    local = cortado[1];
  }
  return salida;
}

/**
 * Normaliza, valida y repara uno o varios correos electrónicos procedentes de un campo bruto.
 *
 * @param {*} bruto - Valor bruto del campo de correo electrónico en la fuente.
 * @returns {{ estado: 'vacio'|'marcador'|'valido'|'reparado'|'conservado', valor: string|null, original: string }}
 *   Resultado de la normalización con el estado, el valor final (o `null`) y el texto original.
 */
export function procesarEmails(bruto) {
  const original = String(bruto ?? '');
  let texto = colapsar(original);
  if (texto === '') return { estado: 'vacio', valor: null, original };
  if (texto.toLowerCase() === MARCADOR_EMAIL) return { estado: 'marcador', valor: null, original };

  // Anotaciones y errores de transcripción conocidos.
  texto = aplicarErratas(texto.replace(CARRER, 'c.').replace(/\s*\([^)]*\)/g, ''), 'correo');
  if (!texto.includes('@')) texto = texto.replace(/arroba/i, '@');
  // Tildes y diéresis no son válidas en el correo: se quitan (Ü→U, Ó→O). La «·» de «col·lectiu» no se toca.
  texto = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  // «col·lectiu» -> «collectiu»: el punto volado no es válido en un correo
  texto = texto.replace(/·/g, '');
  // Sin «@» y con un punto donde iría: «recepcion.muchamiel.grupocasaverde.com» (solo si el dominio es uno conocido)
  if (!texto.includes('@') && !/\s/.test(texto)) {
    const puntos = [...texto.matchAll(/\./g)].map(m => m.index);
    for (const i of puntos) {
      const dominio = texto.slice(i + 1).toLowerCase();
      if (i > 0 && DOMINIOS_CONOCIDOS.includes(dominio)) { texto = `${texto.slice(0, i)}@${dominio}`; break; }
    }
  }
  // Sin «@» y pegado al proveedor: «sakadawaorggmailcom» -> «sakadawaorg@gmailcom» (luego se repara el dominio)
  if (!texto.includes('@') && !/\s/.test(texto)) {
    const pegado = /^([a-z0-9._%+-]{3,}?)(gmail|hotmail|yahoo|outlook)(com|es|coom|comm)$/i.exec(texto);
    if (pegado) texto = `${pegado[1]}@${pegado[2]}${pegado[3]}`;
  }
  // «hotmail,com» -> «hotmail.com»
  texto = texto.replace(/(@[\w-]+(?:\.[\w-]+)*),(com|es|org|net|cat|eu|info)(?=\s|$)/gi, '$1.$2');
  // Sin «@» y con un único «2» (Shift+2 mal pulsado): «direccion2dominio.org»
  if (!texto.includes('@') && !/\s/.test(texto) && (texto.match(/2/g) ?? []).length === 1) {
    const alt = texto.replace('2', '@');
    if (EMAIL_VALIDO.test(alt)) texto = alt;
  }

  const tokens = texto.split(/[\s;,/]+/).filter(Boolean);
  const unir = lista => [...new Set(lista)].join(SEPARADOR);
  const cambiado = texto !== colapsar(original);
  const resultado = (estado, valor) => ({ estado: cambiado && estado === 'valido' ? 'reparado' : estado, valor, original });

  if (tokens.every(t => EMAIL_VALIDO.test(t))) {
    return resultado(tokens.length > 1 ? 'reparado' : 'valido', unir(tokens.map(t => t.toLowerCase())));
  }
  if (tokens.length > 1) {
    const unido = tokens.join('');
    if (EMAIL_VALIDO.test(unido)) return { estado: 'reparado', valor: unido.toLowerCase(), original };
  }
  // Cada token: reparar tal cual o, si trae varios «@», separar los correos pegados y reparar cada uno.
  const reparados = [];
  for (const t of tokens) {
    const simple = (t.match(/@/g) ?? []).length <= 1 ? repararCorreo(t) : null;
    if (simple) { reparados.push(simple); continue; }
    const partes = separarPegados(t);
    const cada = partes?.map(repararCorreo);
    if (!cada || !cada.every(Boolean)) { reparados.length = 0; break; }
    reparados.push(...cada);
  }
  if (reparados.length) return { estado: 'reparado', valor: unir(reparados), original };
  return { estado: 'conservado', valor: colapsar(original), original };
}

// ---------------------------------------------------------------------------
// Teléfonos
// ---------------------------------------------------------------------------

/** Patrón para extraer el número nacional (9 dígitos o 012) eliminando prefijos +34/0034/34. */
const NUMERO = /^(?:\+34|0034|34)?(\d{9}|012)$/;

/**
 * Expande notaciones abreviadas de extensiones telefónicas y números alternativos
 * antes de dividir por separadores.
 *
 * @param {string} texto - Cadena telefónica colapsada.
 * @returns {string} Cadena expandida con extensiones marcadas con `#` y números alternativos desdoblados.
 */
function expandir(texto) {
  return texto
    // Extensiones: «932065910 Ext187», «931820731Ext15», «932065910(187)» -> 932065910#187
    .replace(/(\d{9})\s*\(?\s*(?:ext\.?\s*)?(\d{1,5})\s*\)(?!\d)/gi, '$1#$2')
    .replace(/(\d{9})\s*ext\.?\s*(\d{1,5})(?!\d)/gi, '$1#$2')
    // Número alternativo abreviado: «915327478/9» = 915327478 y 915327479; «935114416/17» = …416 y …417
    .replace(/(\d{9})\s*\/\s*(\d{1,2})(?!\d)/g, (_, base, sufijo) => `${base} ${base.slice(0, 9 - sufijo.length)}${sufijo}`);
}

/**
 * Normaliza, valida y repara uno o varios números de teléfono españoles (incluyendo extensiones).
 * Si hay varios números y alguno es incompleto pero los demás son válidos, conserva los válidos
 * y devuelve los descartados para su registro en el informe.
 *
 * @param {*} bruto - Valor bruto del campo de teléfono en la fuente.
 * @returns {{ estado: 'vacio'|'marcador'|'valido'|'reparado'|'conservado', valor: string|null, original: string, descartados?: Array<string> }}
 *   Resultado de la normalización.
 */
export function procesarTelefonos(bruto) {
  const original = String(bruto ?? '');
  const texto = colapsar(original);
  if (texto === '') return { estado: 'vacio', valor: null, original };
  if (texto === MARCADOR_TELEFONO) return { estado: 'marcador', valor: null, original };

  const trozos = expandir(texto).split(/\s*[;,]\s*|\s+-\s+/).filter(Boolean);
  const numeros = [];
  for (const trozo of trozos) {
    const grupos = trozo.trim().split(/\s+/);
    // Varios números separados por espacios: todos los grupos deben ser un número completo.
    if (grupos.length > 1 && grupos.every(g => /^(?:\+34|0034|34)?\d{9}(#\d+)?$/.test(g))) numeros.push(...grupos);
    else if (grupos.length > 1 && grupos.every(g => /^\+?\d{8,}(#\d+)?$/.test(g))) numeros.push(...grupos);   // números sueltos, alguno incompleto
    else numeros.push(trozo);
  }
  const limpios = numeros.map(n => {
    const [base, ext] = n.replace(/[\s.-]/g, '').split('#');
    const m = NUMERO.exec(base);
    return m && TELEFONO_VALIDO.test(m[1]) ? (ext ? `${m[1]} ext. ${ext}` : m[1]) : null;
  });
  if (limpios.length && limpios.every(Boolean)) {
    const valor = [...new Set(limpios)].join(SEPARADOR);
    return { estado: valor === texto ? 'valido' : 'reparado', valor, original };
  }
  // Varios números y alguno incompleto (8 dígitos…): se conservan los válidos y el original queda en el informe.
  const validos = limpios.filter(Boolean);
  const descartados = numeros.filter((_, i) => !limpios[i]);
  if (numeros.length > 1 && validos.length && descartados.every(n => /^[\d\s.+-]+$/.test(n))) {
    return { estado: 'reparado', valor: [...new Set(validos)].join(SEPARADOR), original, descartados };
  }
  return { estado: 'conservado', valor: texto, original };
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/** Expresión regular para validar URLs HTTP/HTTPS con dominio completo. */
export const URL_VALIDA = /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
/** Mapa de alias de redes sociales a sus dominios canónicos para normalizar menciones `@usuario (Red)`. */
const REDES = { instagram: 'instagram.com', twitter: 'x.com', x: 'x.com', facebook: 'facebook.com', tiktok: 'tiktok.com' };

/**
 * Intenta reparar una URL mal formada: corrige protocolos duplicados o ausentes,
 * transforma `@usuario (Red)` en enlace web, restaura puntos tras `www` o antes del TLD
 * y elimina tildes del nombre de host.
 *
 * @param {string} textoOriginal - URL candidata ya filtrada por `aplicarErratas`.
 * @returns {string|null} URL válida reparada o `null` si no se logra reparar.
 */
function repararUrl(textoOriginal) {
  let texto = textoOriginal.replace(CARRER, 'c.').replace(/[·.,;:]+$/, '');

  // «@usuario (Instagram)» -> perfil de la red social
  const red = /^(?:https?:\/\/)?@([\w.]+)\s*\((instagram|twitter|facebook|tiktok)\)\/?$/i.exec(texto);
  if (red) return `https://www.${REDES[red[2].toLowerCase()]}/${red[1]}`;
  if (/\s/.test(texto)) return null;

  // Protocolos repetidos o mal escritos: http://https://, htpp://
  const protocolos = /^(?:[a-z]{3,5}:\/\/)+/i.exec(texto);
  let protocolo = 'http://';
  if (protocolos) {
    if (/https/i.test(protocolos[0])) protocolo = 'https://';
    texto = texto.slice(protocolos[0].length);
  }
  // «@org» en lugar de «.org» al final del dominio
  texto = texto.replace(/^([^/?#@]+)@(com|org|net|cat|es|eu|info|ong)(?=[/?#]|$)/i, '$1.$2');
  texto = texto.replace(/^xcom(?=[/?#]|$)/i, 'x.com').replace(/^xcom\//i, 'x.com/');

  const m = /^([^/?#:\s]+)(.*)$/.exec(texto);
  if (!m) return null;
  let host = m[1].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/^www[a-z0-9]/.test(host)) host = host.replace(/^www/, 'www.');
  const sinWww = host.replace(/^www\./, '');
  if (!sinWww.includes('.')) {
    const pegado = pegarSufijo(sinWww);
    if (!pegado) return null;
    host = host.startsWith('www.') ? `www.${pegado}` : pegado;
  }
  const candidato = `${protocolo}${host}${m[2]}`;
  return URL_VALIDA.test(candidato) ? candidato : null;
}

/**
 * Normaliza, valida y repara una URL procedente de un campo bruto.
 *
 * @param {*} bruto - Valor bruto del campo web/URL en la fuente.
 * @returns {{ estado: 'vacio'|'valido'|'reparado'|'conservado', valor: string|null, original: string }}
 *   Resultado de la normalización de la URL.
 */
export function procesarUrl(bruto) {
  const original = String(bruto ?? '');
  const sinCorregir = colapsar(original);
  if (sinCorregir === '') return { estado: 'vacio', valor: null, original };
  const texto = aplicarErratas(sinCorregir, 'url');
  const sospechosa = /Carrer|^https?:\/\/www[a-z0-9]|xn--/.test(texto) || !/^https?:\/\/[^/?#]*\./i.test(texto.replace(/^(https?:\/\/)www\./i, '$1'));
  if (URL_VALIDA.test(texto) && !sospechosa) return { estado: texto === sinCorregir ? 'valido' : 'reparado', valor: texto, original };
  const reparada = repararUrl(texto);
  return reparada && URL_VALIDA.test(reparada) ? { estado: reparada === texto ? 'valido' : 'reparado', valor: reparada, original } : { estado: 'conservado', valor: texto, original };
}
