/**
 * Validador final del esquema global de entidades ONGD.
 *
 * Actúa como última barrera de defensa antes de persistir datos en el almacén:
 * verifica que cada entidad cumpla estrictamente los tipos, rangos, enumerados y
 * coherencia territorial (código postal y localidad pertenecientes a su provincia)
 * definidos en el modelo UML y en `db/schema.sql`.
 */

/** Valores permitidos para el enumerado `ambito` en el esquema global. */
export const AMBITOS = [
  'MAYORES', 'DISCAPACIDAD', 'SALUD_MENTAL', 'INFANCIA_Y_JUVENTUD', 'MUJER', 'MIGRACION',
  'INCLUSION_SOCIAL', 'EDUCACION_Y_FORMACION', 'EMPLEO_E_INSERCION_LABORAL',
  'SALUD_Y_ATENCION_SOCIOSANITARIA', 'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  'CULTURA_Y_DESARROLLO_COMUNITARIO',
];

/** Comprueba que un valor sea una cadena no vacía y distinta de marcadores de ausencia (`_U`, `desconocida`). */
const texto = v => typeof v === 'string' && v.trim() !== '' && !/^_u$|^desconocida$/i.test(v.trim());
/** Comprueba que un campo opcional sea nulo, indefinido o una cadena de texto. */
const opcional = v => v === null || v === undefined || typeof v === 'string';

/**
 * Valida una entidad normalizada frente al esquema global y devuelve todos los defectos encontrados.
 *
 * @param {object} e Entidad candidata generada por un extractor regional.
 * @param {string} prefijo Prefijo esperado en `cod_entidad` (`CAT`, `CV` o `CAN`).
 * @returns {string[]} Lista de mensajes de error; si está vacía, la entidad es válida.
 */
export function problemasDeEntidad(e, prefijo) {
  const p = [];
  if (!e || typeof e !== 'object') return ['No es un objeto.'];

  // Identificador único con prefijo regional y sufijo no vacío ni marcador.
  if (!texto(e.cod_entidad) || !e.cod_entidad.startsWith(`${prefijo}:`) || e.cod_entidad.length <= prefijo.length + 1 || /^_u$|^desconocida$/i.test(String(e.cod_entidad).slice(prefijo.length + 1).trim())) p.push(`cod_entidad debe empezar por "${prefijo}:" y contener un identificador válido.`);
  if (!texto(e.nombre)) p.push('nombre vacío.');
  if (!texto(e.direccion)) p.push('direccion vacía.');
  // El código postal debe tener 5 dígitos reales (99999 se rechaza por ser marcador sintético).
  if (!/^[0-9]{5}$/.test(String(e.codigo_postal ?? '')) || e.codigo_postal === '99999') p.push('codigo_postal ausente o inválido; debe tener cinco dígitos y no ser un marcador.');

  // El ámbito es obligatorio y debe pertenecer al enum cerrado.
  if (e.ambito == null) p.push('ambito vacío; es obligatorio para la búsqueda.');
  else if (!AMBITOS.includes(e.ambito)) p.push(`ambito "${e.ambito}" no pertenece al enum.`);

  for (const campo of ['direccion', 'codigo_postal', 'descripcion', 'contacto', 'url']) if (!opcional(e[campo])) p.push(`${campo} debe ser texto o null.`);

  // Coordenadas geográficas dentro de los rangos WGS84 válidos.
  if (!(typeof e.longitud === 'number' && Number.isFinite(e.longitud) && e.longitud >= -180 && e.longitud <= 180)) p.push('longitud ausente o fuera de rango.');
  if (!(typeof e.latitud === 'number' && Number.isFinite(e.latitud) && e.latitud >= -90 && e.latitud <= 90)) p.push('latitud ausente o fuera de rango.');

  // Validación de la relación con localidad (código INE de 5 dígitos) y provincia (código de 2 dígitos).
  const l = e.en_localidad;
  if (!l || !texto(l.codigo) || !texto(l.nombre)) p.push('en_localidad requiere codigo y nombre.');
  if (l && (!/^\d{5}$/.test(String(l.codigo ?? '')) || l.codigo === '99999' || /^_u$/i.test(String(l.codigo ?? '').trim()) || /^desconocida$/i.test(String(l.nombre ?? '').trim()))) p.push('en_localidad contiene un código o nombre marcador/desconocido.');
  const pr = l?.en_provincia;
  if (!pr || !texto(pr.codigo) || !texto(pr.nombre)) p.push('en_provincia requiere codigo y nombre.');
  if (pr && (!/^\d{2}$/.test(String(pr.codigo ?? '')) || pr.codigo === '99' || /^desconocida$/i.test(String(pr.nombre ?? '').trim()) || /^_u$/i.test(String(pr.codigo ?? '').trim()))) p.push('en_provincia contiene un valor marcador o desconocido.');

  // Coherencia territorial: los dos primeros dígitos del municipio y del CP deben coincidir con la provincia.
  if (l && pr && /^\d{5}$/.test(String(l.codigo ?? '')) && /^\d{2}$/.test(String(pr.codigo ?? '')) && String(l.codigo).slice(0, 2) !== String(pr.codigo)) p.push('en_localidad no pertenece a la provincia indicada.');
  if (pr && /^\d{2}$/.test(String(pr.codigo ?? '')) && /^\d{5}$/.test(String(e.codigo_postal ?? '')) && String(e.codigo_postal).slice(0, 2) !== String(pr.codigo)) p.push('codigo_postal no pertenece a la provincia indicada.');
  return p;
}
