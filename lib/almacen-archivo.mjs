/**
 * @fileoverview Almacén local persistido en formato JSON para compartir estado
 * entre la API de Carga y la API de Búsqueda cuando se ejecutan como procesos
 * independientes sin Supabase configurado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AlmacenMemoria } from '../api/almacen-memoria.mjs';

/**
 * Lee y valida una instantánea (snapshot) del almacén desde un archivo JSON en disco.
 * Si el archivo no existe o está vacío, devuelve colecciones vacías.
 *
 * @param {string} rutaArchivo - Ruta al archivo JSON de persistencia.
 * @returns {{ entidades: Array<object>, localidades: Array<object>, provincias: Array<object>, fuentes: Array<object> }}
 *   Objeto con las cuatro colecciones normalizadas como arrays.
 */
export function leerSnapshotArchivo(rutaArchivo) {
  if (!rutaArchivo || !fs.existsSync(rutaArchivo)) {
    return { entidades: [], localidades: [], provincias: [], fuentes: [] };
  }
  const contenido = fs.readFileSync(rutaArchivo, 'utf8').trim();
  if (!contenido) return { entidades: [], localidades: [], provincias: [], fuentes: [] };
  const datos = JSON.parse(contenido);
  return {
    entidades: Array.isArray(datos.entidades) ? datos.entidades : [],
    localidades: Array.isArray(datos.localidades) ? datos.localidades : [],
    provincias: Array.isArray(datos.provincias) ? datos.provincias : [],
    fuentes: Array.isArray(datos.fuentes) ? datos.fuentes : [],
  };
}

/**
 * Implementación del almacén respaldada por un archivo JSON en disco.
 * Extiende `AlmacenMemoria` recargando desde disco antes de cada lectura o escritura
 * para mantener coherencia entre procesos separados (p. ej. API de Carga y API de Búsqueda).
 */
export class AlmacenArchivo extends AlmacenMemoria {
  /**
   * Crea una instancia del almacén en archivo y carga su estado inicial desde disco.
   *
   * @param {string} rutaArchivo - Ruta relativa o absoluta al archivo JSON compartido.
   */
  constructor(rutaArchivo) {
    super();
    this.tipo = 'archivo';
    this.rutaArchivo = path.resolve(rutaArchivo);
    this.recargarDesdeDisco();
  }

  /**
   * Limpia las estructuras en memoria y las repuebla con el contenido actual del archivo en disco.
   *
   * @returns {void}
   */
  recargarDesdeDisco() {
    this.vaciar();
    const snap = leerSnapshotArchivo(this.rutaArchivo);
    for (const p of snap.provincias) if (p?.codigo) this.provincias.set(p.codigo, p);
    for (const l of snap.localidades) if (l?.codigo) this.localidades.set(l.codigo, l);
    for (const e of snap.entidades) if (e?.cod_entidad) this.entidades.set(e.cod_entidad, e);
    for (const f of snap.fuentes) {
      if (f?.fuente) this.fuentes.set(f.fuente, { cargada_en: f.cargada_en, cargados: f.cargados });
    }
  }

  /**
   * Serializa el estado en memoria y lo escribe en disco de forma atómica.
   * Utiliza un archivo temporal con el PID del proceso y `renameSync` para evitar
   * lecturas parciales o corrupción si otro proceso accede concurrentemente.
   *
   * @returns {void}
   */
  guardarEnDisco() {
    fs.mkdirSync(path.dirname(this.rutaArchivo), { recursive: true });
    const payload = {
      fuentes: [...this.fuentes].map(([fuente, v]) => ({ fuente, ...v })),
      provincias: [...this.provincias.values()],
      localidades: [...this.localidades.values()],
      entidades: [...this.entidades.values()],
    };
    const temporal = `${this.rutaArchivo}.${process.pid}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(temporal, this.rutaArchivo);
  }

  /**
   * Devuelve el estado actual del almacén tras sincronizar con el disco.
   *
   * @returns {Promise<object>} Resumen de fuentes cargadas y totales de registros.
   */
  async estado() {
    this.recargarDesdeDisco();
    return super.estado();
  }

  /**
   * Carga las entidades de una fuente en el almacén y persiste el resultado en disco.
   *
   * @param {string} fuente - Código de la fuente ('CAT', 'CV' o 'CAN').
   * @param {Array<object>} entidades - Lista de entidades normalizadas a insertar.
   * @returns {Promise<object>} Estadísticas de carga devueltas por `AlmacenMemoria.cargar`.
   */
  async cargar(fuente, entidades) {
    this.recargarDesdeDisco();
    const resultado = await super.cargar(fuente, entidades);
    this.guardarEnDisco();
    return resultado;
  }

  /**
   * Vacía todo el almacén (entidades, localidades, provincias y cerrojos de fuentes)
   * y guarda el estado vacío en disco.
   *
   * @returns {Promise<object>} Conteo de registros eliminados previo al borrado.
   */
  async borrar() {
    this.recargarDesdeDisco();
    const antes = await super.borrar();
    this.guardarEnDisco();
    return antes;
  }
}
