/**
 * @fileoverview Restaura espacios en nombres y direcciones que vienen pegados en el origen
 * (por ejemplo en CAT: `FundacióServeiGironídePedagogiaSocial`).
 *
 * Solo separa por fronteras seguras (transiciones minúscula-mayúscula, puntuación,
 * conectores y partículas conocidas); un tramo completamente en minúsculas no se parte
 * para evitar falsos positivos.
 */

/** Rango de caracteres considerados minúsculas, incluyendo apóstrofos. */
const MINUSCULA = 'a-zà-ÿ·\'’';
/** Rango de caracteres considerados mayúsculas (incluyendo acentuadas). */
const MAYUSCULA = 'A-ZÀ-Ý';
/** Minúsculas sin apóstrofo: tras un apóstrofo (`l'Església`) no se inserta espacio. */
const MINUSCULA_SIN_APOSTROFO = 'a-zà-ÿ·';
import { CORRECCIONES, aplicarErratas } from './contacto.mjs';
/** Partículas largas que pueden ir pegadas al final de una palabra antes de una mayúscula. */
const PARTICULAS_LARGAS = CORRECCIONES.particulas_largas;
/** Lista ordenada de conectores cortos (preposiciones/artículos) usados en español y catalán. */
const CONECTORES = CORRECCIONES.conectores;

/**
 * Normaliza la separación alrededor de apóstrofos catalanes en nombres y vías:
 * `Del'Església` -> `de l'Església`, `Ramblad'Egara` -> `Rambla d'Egara`.
 *
 * @param {string} t - Texto parcialmente separado.
 * @returns {string} Texto con los apóstrofos espaciados correctamente.
 */
function apostrofos(t) {
  return t.replace(/(^|\s)([Dd])el'(?=[A-ZÀ-Ý])/g, (_, pre, d) => (pre === '' ? `${d}e l'` : `${pre}de l'`))
          .replace(/([a-zà-ÿ]{4,})del'(?=[A-ZÀ-Ý])/g, "$1 de l'")
          .replace(/([a-zà-ÿ]{4,})d'(?=[A-ZÀ-Ý])/g, "$1 d'")
          .replace(/(\s)D'(?=[A-ZÀ-Ý])/g, "$1d'");
}

/**
 * Trocea recursivamente una racha de conectores pegados (`perla` -> `['per', 'la']`).
 *
 * @param {string} racha - Subcadena en minúsculas compuesta por conectores concatenados.
 * @returns {Array<string>|null} Lista de conectores encontrados o `null` si no se puede cubrir entera.
 */
function trocearConectores(racha) {
  if (!racha) return [];
  for (const c of CONECTORES) {
    if (racha.startsWith(c)) { const resto = trocearConectores(racha.slice(c.length)); if (resto) return [c, ...resto]; }
  }
  return null;
}

/**
 * Separa palabras largas en minúsculas seguidas de 2 o más conectores (`Associacióperla`,
 * `Asociaciónparala`) o de `para/per/sense/amb/del/dels` sueltos.
 * Un solo conector corto (`de`, `la`…) pegado a una palabra se deja intacto salvo la regla específica de `de`.
 *
 * @param {string} texto - Texto con fronteras mayúscula/minúscula ya separadas.
 * @returns {string} Texto con los conectores finales separados.
 */
function separarConectores(texto) {
  return texto.replace(new RegExp(`[${MAYUSCULA}][${MINUSCULA_SIN_APOSTROFO}]{5,}`, 'g'), palabra => {
    for (let k = 8; k < palabra.length; k++) {                       // base de al menos 8 letras: evita partir «Ciutadella»
      const partes = trocearConectores(palabra.slice(k));
      if (partes && !['i', 'y'].includes(partes[partes.length - 1]) && (partes.length >= 2 || PARTICULAS_LARGAS.concat('per').includes(partes[0]))) return `${palabra.slice(0, k)} ${partes.join(' ')}`;
    }
    return palabra;
  });
}

/**
 * Restaura espacios en un nombre de entidad que viene pegado sin espacios en blanco.
 * Si el texto original ya contiene espacios, se devuelve sin modificar.
 *
 * @param {*} texto - Nombre bruto de la entidad.
 * @returns {string} Nombre con espacios restaurados y erratas conocidas corregidas.
 */
export function separarNombre(texto) {
  const original = String(texto ?? '');
  if (!original || /\s/.test(original)) return original;     // si ya trae espacios no se toca
  let t = original
    .replace(new RegExp(`([${MINUSCULA_SIN_APOSTROFO}])([${MAYUSCULA}])`, 'g'), '$1 $2')   // FundacióServei -> Fundació Servei
    .replace(/([,;:])(?=[^\s\d])/g, '$1 ')                                    // AMAZAN:Promoció -> AMAZAN: Promoció
    .replace(/(\p{L})\(/gu, '$1 (')                                           // Sud(Ong -> Sud (Ong
    .replace(/\)(?=\p{L})/gu, ') ');
  t = t.replace(new RegExp(`([${MINUSCULA}]{3,}?)(${PARTICULAS_LARGAS.join('|')})(?= [${MAYUSCULA}])`, 'g'), '$1 $2');
  t = apostrofos(separarConectores(t));
  // «de» pegado: solo en palabras largas (Amigosde, Alianzade) para no partir Verde, Grande…
  t = t.replace(new RegExp(`\\b([${MAYUSCULA}][${MINUSCULA}]{5,})de(?= [${MAYUSCULA}])`, 'g'), '$1 de');
  return aplicarErratas(t.replace(/\s{2,}/g, ' ').trim(), 'nombre');
}

/**
 * Normaliza una dirección pegada (`CarrerCentre10àtic` -> `Carrer Centre, 10 àtic`):
 * inserta espacio antes de cada mayúscula (separando el tipo de vía del nombre),
 * añade coma antes del número de la vía y separa el número de la planta/puerta
 * (`84baixos` -> `84 baixos`; `1a`, `7e` se mantienen).
 * Solo actúa sobre direcciones pegadas (sin espacios); si ya traen espacios no se tocan.
 *
 * @param {*} texto - Dirección bruta de la entidad.
 * @returns {string} Dirección normalizada con espacios, coma ante el portal y erratas corregidas.
 */
export function normalizarDireccion(texto) {
  const original = String(texto ?? '');
  if (!original || /\s/.test(original)) return original;
  let t = original
    .replace(new RegExp(`([${MINUSCULA_SIN_APOSTROFO}])([${MAYUSCULA}])`, 'g'), '$1 $2')
    .replace(/([,;:])(?=[^\s])/g, '$1 ')
    .replace(/(\p{L})\(/gu, '$1 (')
    .replace(/\)(?=\p{L})/gu, ') ');
  t = apostrofos(t);
  // «de» e «i» pegados a la palabra anterior: Travesserade Gràcia, Costai Cuxart
  t = t.replace(new RegExp(`([${MINUSCULA}]{3,}?)(${PARTICULAS_LARGAS.join('|')})(?= [${MAYUSCULA}])`, 'g'), '$1 $2')
       .replace(new RegExp(`\\b([${MAYUSCULA}][${MINUSCULA}]{3,})de(?= [${MAYUSCULA}])`, 'g'), '$1 de')
       .replace(new RegExp(`\\b([${MAYUSCULA}][${MINUSCULA}]{3,}[aeo])i(?= [${MAYUSCULA}])`, 'g'), '$1 i');
  // Tipo de vía + conectores pegados: «Carrerdela Lluna» -> «Carrer de la Lluna»
  t = t.replace(new RegExp(`(^|\\s)(${CORRECCIONES.tipos_de_via.join('|')})((?:${CONECTORES.join('|')})+)(?=[\\s,]|[${MAYUSCULA}]|$)`, 'gu'), (todo, pre, tipo, racha) => {
    const partes = trocearConectores(racha);
    return partes ? `${pre}${tipo} ${partes.join(' ')} ` : todo;
  });
  // «nº»/«número» pegado al nombre de la calle: «Santandernº» -> «Santander nº»
  t = t.replace(new RegExp(`([${MINUSCULA_SIN_APOSTROFO}]{3,})(${CORRECCIONES.marcadores_de_numero.join('|')})(?![a-zà-ÿ])`, 'g'), '$1 $2');
  // Número de la vía: coma delante del primero que sigue a una letra; después, espacios.
  const cifra = /\d/.exec(t);
  if (cifra && cifra.index > 0 && /\p{L}/u.test(t[cifra.index - 1])) t = `${t.slice(0, cifra.index)}, ${t.slice(cifra.index)}`;
  t = t.replace(/(\p{L})(\d)/gu, '$1 $2');                  // planta/puerta pegada a letras: baixos1 -> baixos 1
  t = t.replace(/(\d)(\p{L}{3,})/gu, '$1 $2');            // 84baixos -> 84 baixos; 1a / 7e se mantienen
  // Letra suelta de bloque/escalera pegada a la planta o puerta: «Dbaixos» -> «D baixos»
  t = t.replace(new RegExp(`(?<![A-Za-zÀ-ÿ])([${MAYUSCULA}])(${CORRECCIONES.unidades_de_vivienda.join('|')})(?![A-Za-zÀ-ÿ])`, 'g'), '$1 $2');
  return aplicarErratas(t.replace(/\s{2,}/g, ' ').trim(), 'direccion');
}
