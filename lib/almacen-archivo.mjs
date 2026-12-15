// Almacén local persistido en JSON para compartir estado entre la API de Carga y la API de Búsqueda
// cuando se ejecutan como procesos independientes sin Supabase configurado.
import fs from 'node:fs';
import path from 'node:path';
import { AlmacenMemoria } from '../api/almacen-memoria.mjs';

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

export class AlmacenArchivo extends AlmacenMemoria {
  constructor(rutaArchivo) {
    super();
    this.tipo = 'archivo';
    this.rutaArchivo = path.resolve(rutaArchivo);
    this.recargarDesdeDisco();
  }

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

  async estado() {
    this.recargarDesdeDisco();
    return super.estado();
  }

  async cargar(fuente, entidades) {
    this.recargarDesdeDisco();
    const resultado = await super.cargar(fuente, entidades);
    this.guardarEnDisco();
    return resultado;
  }

  async borrar() {
    this.recargarDesdeDisco();
    const antes = await super.borrar();
    this.guardarEnDisco();
    return antes;
  }
}
