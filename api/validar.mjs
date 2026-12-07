// Última comprobación antes de subir al almacén: cada entidad debe cumplir el diagrama UML.
export const AMBITOS = [
  'MAYORES', 'DISCAPACIDAD', 'SALUD_MENTAL', 'INFANCIA_Y_JUVENTUD', 'MUJER', 'MIGRACION',
  'INCLUSION_SOCIAL', 'EDUCACION_Y_FORMACION', 'EMPLEO_E_INSERCION_LABORAL',
  'SALUD_Y_ATENCION_SOCIOSANITARIA', 'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
  'CULTURA_Y_DESARROLLO_COMUNITARIO',
];

const texto = v => typeof v === 'string' && v.trim() !== '' && !/^_u$|^desconocida$/i.test(v.trim());
const opcional = v => v === null || v === undefined || typeof v === 'string';

/** Devuelve la lista de problemas de una entidad (vacía si es válida). */
export function problemasDeEntidad(e, prefijo) {
  const p = [];
  if (!e || typeof e !== 'object') return ['No es un objeto.'];
  if (!texto(e.cod_entidad) || !e.cod_entidad.startsWith(`${prefijo}:`) || e.cod_entidad.length <= prefijo.length + 1 || /^_u$|^desconocida$/i.test(String(e.cod_entidad).slice(prefijo.length + 1).trim())) p.push(`cod_entidad debe empezar por "${prefijo}:" y contener un identificador válido.`);
  if (!texto(e.nombre)) p.push('nombre vacío.');
  if (!texto(e.direccion)) p.push('direccion vacía.');
  if (!/^[0-9]{5}$/.test(String(e.codigo_postal ?? '')) || e.codigo_postal === '99999') p.push('codigo_postal ausente o inválido; debe tener cinco dígitos y no ser un marcador.');
  if (e.ambito == null) p.push('ambito vacío; es obligatorio para la búsqueda.');
  else if (!AMBITOS.includes(e.ambito)) p.push(`ambito "${e.ambito}" no pertenece al enum.`);
  for (const campo of ['direccion', 'codigo_postal', 'descripcion', 'contacto', 'url']) if (!opcional(e[campo])) p.push(`${campo} debe ser texto o null.`);
  if (!(typeof e.longitud === 'number' && Number.isFinite(e.longitud) && e.longitud >= -180 && e.longitud <= 180)) p.push('longitud ausente o fuera de rango.');
  if (!(typeof e.latitud === 'number' && Number.isFinite(e.latitud) && e.latitud >= -90 && e.latitud <= 90)) p.push('latitud ausente o fuera de rango.');
  if (e.altitud != null && !(typeof e.altitud === 'number' && e.altitud >= -500 && e.altitud <= 9000)) p.push('altitud fuera de rango.');
  const l = e.en_localidad;
  if (!l || !texto(l.codigo) || !texto(l.nombre)) p.push('en_localidad requiere codigo y nombre.');
  if (l && (!/^\d{5}$/.test(String(l.codigo ?? '')) || l.codigo === '99999' || /^_u$/i.test(String(l.codigo ?? '').trim()) || /^desconocida$/i.test(String(l.nombre ?? '').trim()))) p.push('en_localidad contiene un código o nombre marcador/desconocido.');
  const pr = l?.en_provincia;
  if (!pr || !texto(pr.codigo) || !texto(pr.nombre)) p.push('en_provincia requiere codigo y nombre.');
  if (pr && (!/^\d{2}$/.test(String(pr.codigo ?? '')) || pr.codigo === '99' || /^desconocida$/i.test(String(pr.nombre ?? '').trim()) || /^_u$/i.test(String(pr.codigo ?? '').trim()))) p.push('en_provincia contiene un valor marcador o desconocido.');
  if (l && pr && /^\d{5}$/.test(String(l.codigo ?? '')) && /^\d{2}$/.test(String(pr.codigo ?? '')) && String(l.codigo).slice(0, 2) !== String(pr.codigo)) p.push('en_localidad no pertenece a la provincia indicada.');
  if (pr && /^\d{2}$/.test(String(pr.codigo ?? '')) && /^\d{5}$/.test(String(e.codigo_postal ?? '')) && String(e.codigo_postal).slice(0, 2) !== String(pr.codigo)) p.push('codigo_postal no pertenece a la provincia indicada.');
  return p;
}
