/**
 * Almacén en memoria con la misma semántica transaccional que `db/schema.sql`.
 *
 * Se utiliza en pruebas automatizadas y ejecuciones locales sin Supabase ni fichero
 * compartido. Mantiene mapas en RAM para entidades, localidades, provincias y fuentes cargadas.
 */

/**
 * Error tipado emitido por cualquiera de las implementaciones de almacén.
 */
export class ErrorAlmacen extends Error {
  /**
   * @param {string} codigo Código simbólico del error (p. ej. `FUENTE_YA_CARGADA`, `SIN_CONEXION`).
   * @param {string} [mensaje] Mensaje descriptivo para el usuario o la respuesta HTTP.
   */
  constructor(codigo, mensaje) { super(mensaje ?? codigo); this.codigo = codigo; }
}

/**
 * Implementación en memoria del contrato de almacén (`estado`, `cargar`, `borrar`).
 */
export class AlmacenMemoria {
  constructor() {
    this.tipo = 'memoria';
    this.vaciar();
  }

  /** Reinicia todas las colecciones internas a estado vacío. */
  vaciar() {
    this.entidades = new Map();
    this.localidades = new Map();
    this.provincias = new Map();
    this.fuentes = new Map();
  }

  /**
   * Devuelve el resumen actual del almacén ordenado por código de fuente.
   *
   * @returns {Promise<object>} Estado con el tipo de almacén, fuentes cargadas y totales.
   */
  async estado() {
    return {
      almacen: this.tipo,
      fuentes: [...this.fuentes].map(([fuente, v]) => ({ fuente, ...v })).sort((a, b) => a.fuente.localeCompare(b.fuente)),
      totales: { entidades: this.entidades.size, localidades: this.localidades.size, provincias: this.provincias.size },
    };
  }

  /**
   * Carga atómicamente todas las entidades de una fuente en memoria.
   *
   * @param {string} fuente Identificador de la fuente (`CAT`, `CV`, `CAN`).
   * @param {Array<object>} entidades Entidades validadas a insertar.
   * @returns {Promise<object>} Contadores resultantes de la operación.
   * @throws {ErrorAlmacen} Con código `FUENTE_YA_CARGADA` si la fuente ya existe.
   */
  async cargar(fuente, entidades) {
    if (this.fuentes.has(fuente)) throw new ErrorAlmacen('FUENTE_YA_CARGADA', `La fuente ${fuente} ya está cargada. Borre el almacén antes de volver a cargarla.`);
    // Semántica todo o nada: se trabaja sobre copias y solo se reemplazan los mapas si no hay errores.
    const provincias = new Map(this.provincias), localidades = new Map(this.localidades), ents = new Map(this.entidades);
    let conflictos = 0;
    for (const e of entidades) {
      const l = e.en_localidad, p = l.en_provincia;
      if (!provincias.has(p.codigo)) provincias.set(p.codigo, { codigo: p.codigo, nombre: p.nombre });
      const previa = localidades.get(l.codigo);
      if (!previa) localidades.set(l.codigo, { codigo: l.codigo, nombre: l.nombre, provincia: p.codigo });
      else if (previa.nombre !== l.nombre) conflictos++;
      ents.set(e.cod_entidad, { ...e, fuente });
    }
    this.provincias = provincias; this.localidades = localidades; this.entidades = ents;
    this.fuentes.set(fuente, { cargada_en: new Date().toISOString(), cargados: entidades.length });
    return { entidades: entidades.length, localidades: localidades.size, provincias: provincias.size, localidades_con_nombre_distinto: conflictos };
  }

  /**
   * Vacía todo el almacén y devuelve los contadores previos al borrado.
   *
   * @returns {Promise<object>} Número de entidades, localidades, provincias y fuentes eliminadas.
   */
  async borrar() {
    const antes = { entidades: this.entidades.size, localidades: this.localidades.size, provincias: this.provincias.size, fuentes: this.fuentes.size };
    this.vaciar();
    return antes;
  }
}
