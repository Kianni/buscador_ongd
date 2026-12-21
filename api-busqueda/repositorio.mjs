/**
 * Capa de repositorio de la API de Búsqueda.
 *
 * Abstrae tres backends de lectura intercambiables bajo el mismo contrato
 * (`buscar`, `listarParaMapa`, `listarFiltros`):
 * - `RepositorioSupabase`: consultas REST/PostgREST contra Supabase.
 * - `RepositorioMemoria`: filtrado en RAM sobre un array o un `AlmacenMemoria`.
 * - `RepositorioArchivo`: subclase de `RepositorioMemoria` que lee un snapshot JSON en disco.
 */
import path from 'node:path';
import { leerSnapshotArchivo } from '../lib/almacen-archivo.mjs';
import {
  esCodigoLocalidad,
  esCodigoProvincia,
  normalizarTexto,
  proyectarPuntoMapa,
  proyectarResultadoBusqueda,
  tieneCoordenadasValidas,
} from './busqueda.mjs';

/**
 * Error tipado emitido por los repositorios ante fallos de red, clave o lectura de almacén.
 */
export class ErrorRepositorio extends Error {
  /**
   * @param {string} codigo Código simbólico (`SIN_CONEXION`, `CLAVE_NO_VALIDA`, `ERROR_ALMACEN`).
   * @param {string} [mensaje] Mensaje descriptivo.
   */
  constructor(codigo, mensaje) {
    super(mensaje ?? codigo);
    this.name = 'ErrorRepositorio';
    this.codigo = codigo;
  }
}

/** Proyección PostgREST para búsquedas (sin latitud/longitud) con join interno a localidad y provincia. */
const SELECT_BUSQUEDA =
  'cod_entidad,nombre,ambito,direccion,codigo_postal,descripcion,contacto,url,fuente,localidad!inner(codigo,nombre,provincia!inner(codigo,nombre))';

/** Proyección PostgREST para el endpoint de mapa (solo 8 campos esenciales para marcadores). */
const SELECT_MAPA =
  'cod_entidad,nombre,ambito,direccion,latitud,longitud,localidad!inner(nombre,provincia!inner(nombre))';

/** Elimina comodines `*` para evitar alterar patrones `ilike` en PostgREST. */
function sanitizarIlike(valor) {
  return String(valor).replaceAll('*', '');
}

/** Elimina caracteres reservados de sintaxis `or=(...)` en PostgREST (`*`, `(`, `)`, `,`). */
function sanitizarOr(valor) {
  return String(valor).replace(/[*(),]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Extrae el total de filas de la cabecera HTTP `Content-Range` (p. ej. `0-19/142`). */
function parsearTotalContentRange(cabecera, respaldo) {
  if (!cabecera) return respaldo;
  const m = /\/(\d+)$/.exec(String(cabecera).trim());
  return m ? Number(m[1]) : respaldo;
}

/** Comparador alfabético en español insensible a mayúsculas y tildes. */
function compararTextoEs(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base' });
}

/**
 * Repositorio de solo lectura que consulta las tablas `entidad`, `localidad` y `provincia`
 * en Supabase mediante PostgREST.
 */
export class RepositorioSupabase {
  constructor({ url, clave, fetchFn = fetch }) {
    this.tipo = 'supabase';
    this.url = String(url ?? '').replace(/\/+$/, '');
    this.clave = clave;
    this.fetchFn = fetchFn;
  }

  async consultar(tabla, params, { contar = false } = {}) {
    const query = params.toString();
    const destino = `${this.url}/rest/v1/${tabla}${query ? `?${query}` : ''}`;
    const headers = {
      Accept: 'application/json',
      apikey: this.clave,
      Authorization: `Bearer ${this.clave}`,
    };
    if (contar) headers.Prefer = 'count=exact';

    let respuesta;
    try {
      respuesta = await this.fetchFn(destino, { method: 'GET', headers });
    } catch (e) {
      throw new ErrorRepositorio('SIN_CONEXION', `No se pudo conectar con Supabase: ${e.message}`);
    }

    const texto = await respuesta.text();
    let datos = null;
    try {
      datos = texto ? JSON.parse(texto) : null;
    } catch {
      /* respuesta no JSON */
    }

    if (!respuesta.ok) {
      const mensaje = datos?.message ?? texto.slice(0, 200);
      if (respuesta.status === 401 || respuesta.status === 403) {
        throw new ErrorRepositorio(
          'CLAVE_NO_VALIDA',
          'Supabase rechazó la clave: compruebe SUPABASE_SERVICE_ROLE_KEY.',
        );
      }
      throw new ErrorRepositorio('ERROR_ALMACEN', `Supabase respondió ${respuesta.status}: ${mensaje}`);
    }

    const filas = Array.isArray(datos) ? datos : [];
    const contentRange = respuesta.headers?.get?.('content-range') ?? null;
    return {
      filas,
      total: contar ? parsearTotalContentRange(contentRange, filas.length) : filas.length,
    };
  }

  async buscar(filtros = {}) {
    const params = new URLSearchParams();
    params.set('select', SELECT_BUSQUEDA);

    if (filtros.ambito) params.set('ambito', `eq.${filtros.ambito}`);
    if (filtros.fuente) params.set('fuente', `eq.${filtros.fuente}`);
    if (filtros.codigo_postal) params.set('codigo_postal', `eq.${filtros.codigo_postal}`);

    if (filtros.localidad) {
      if (esCodigoLocalidad(filtros.localidad)) {
        params.set('localidad_codigo', `eq.${filtros.localidad}`);
      } else {
        params.set('localidad.nombre', `ilike.*${sanitizarIlike(filtros.localidad)}*`);
      }
    }

    if (filtros.provincia) {
      if (esCodigoProvincia(filtros.provincia)) {
        params.set('localidad.provincia_codigo', `eq.${filtros.provincia}`);
      } else {
        params.set('localidad.provincia.nombre', `ilike.*${sanitizarIlike(filtros.provincia)}*`);
      }
    }

    if (filtros.nombre) {
      params.set('nombre', `ilike.*${sanitizarIlike(filtros.nombre)}*`);
    }

    if (filtros.q) {
      const q = sanitizarOr(filtros.q);
      if (q) {
        params.set('or', `(nombre.ilike.*${q}*,descripcion.ilike.*${q}*,direccion.ilike.*${q}*)`);
      }
    }

    params.set('order', 'nombre.asc');
    if (filtros.limite !== undefined) params.set('limit', String(filtros.limite));
    if (filtros.desplazamiento !== undefined) params.set('offset', String(filtros.desplazamiento));

    const { filas, total } = await this.consultar('entidad', params, { contar: true });
    return {
      total,
      resultados: filas.map(proyectarResultadoBusqueda),
    };
  }

  async listarParaMapa() {
    const params = new URLSearchParams();
    params.set('select', SELECT_MAPA);
    params.set('latitud', 'not.is.null');
    params.set('longitud', 'not.is.null');
    params.set('order', 'nombre.asc');

    const { filas } = await this.consultar('entidad', params);
    return filas.filter(tieneCoordenadasValidas).map(proyectarPuntoMapa);
  }

  async listarFiltros() {
    const paramsProv = new URLSearchParams();
    paramsProv.set('select', 'codigo,nombre');
    paramsProv.set('order', 'nombre.asc');

    const paramsLoc = new URLSearchParams();
    paramsLoc.set('select', 'codigo,nombre,provincia_codigo');
    paramsLoc.set('order', 'nombre.asc');

    const [prov, loc] = await Promise.all([
      this.consultar('provincia', paramsProv),
      this.consultar('localidad', paramsLoc),
    ]);

    return {
      provincias: prov.filas.map(p => ({ codigo: p.codigo, nombre: p.nombre })),
      localidades: loc.filas.map(l => ({
        codigo: l.codigo,
        nombre: l.nombre,
        provincia_codigo: l.provincia_codigo,
      })),
    };
  }
}

/**
 * Repositorio en memoria para pruebas y ejecución sin base de datos externa.
 * Acepta tanto un array de entidades como una instancia de `AlmacenMemoria` (con `entidades` Map).
 */
export class RepositorioMemoria {
  constructor(entidadesIniciales = []) {
    this.tipo = 'memoria';
    if (entidadesIniciales && typeof entidadesIniciales === 'object' && entidadesIniciales.entidades instanceof Map) {
      this.almacen = entidadesIniciales;
      this.entidades = null;
    } else {
      this.almacen = null;
      this.entidades = Array.isArray(entidadesIniciales) ? [...entidadesIniciales] : [];
    }
  }

  obtenerRegistros() {
    return this.almacen ? [...this.almacen.entidades.values()] : this.entidades;
  }

  async buscar(filtros = {}) {
    const qNorm = filtros.q ? normalizarTexto(filtros.q) : null;
    const nombreNorm = filtros.nombre ? normalizarTexto(filtros.nombre) : null;
    const provEsCodigo = filtros.provincia ? esCodigoProvincia(filtros.provincia) : false;
    const provNorm = filtros.provincia && !provEsCodigo ? normalizarTexto(filtros.provincia) : null;
    const locEsCodigo = filtros.localidad ? esCodigoLocalidad(filtros.localidad) : false;
    const locNorm = filtros.localidad && !locEsCodigo ? normalizarTexto(filtros.localidad) : null;

    const coincidentes = this.obtenerRegistros()
      .map(registro => proyectarResultadoBusqueda(registro))
      .filter(ent => {
        if (filtros.ambito && ent.ambito !== filtros.ambito) return false;
        if (filtros.fuente && ent.fuente !== filtros.fuente) return false;
        if (filtros.codigo_postal && ent.codigo_postal !== filtros.codigo_postal) return false;

        if (filtros.provincia) {
          if (provEsCodigo) {
            if (ent.provincia.codigo !== filtros.provincia) return false;
          } else if (!normalizarTexto(ent.provincia.nombre).includes(provNorm)) {
            return false;
          }
        }

        if (filtros.localidad) {
          if (locEsCodigo) {
            if (ent.localidad.codigo !== filtros.localidad) return false;
          } else if (!normalizarTexto(ent.localidad.nombre).includes(locNorm)) {
            return false;
          }
        }

        if (nombreNorm && !normalizarTexto(ent.nombre).includes(nombreNorm)) return false;

        if (qNorm) {
          const coincide =
            normalizarTexto(ent.nombre).includes(qNorm) ||
            normalizarTexto(ent.descripcion).includes(qNorm) ||
            normalizarTexto(ent.direccion).includes(qNorm);
          if (!coincide) return false;
        }

        return true;
      })
      .sort((a, b) => compararTextoEs(a.nombre, b.nombre) || String(a.cod_entidad).localeCompare(String(b.cod_entidad)));

    const total = coincidentes.length;
    const inicio = filtros.desplazamiento ?? 0;
    const resultados =
      filtros.limite !== undefined
        ? coincidentes.slice(inicio, inicio + filtros.limite)
        : coincidentes.slice(inicio);

    return { total, resultados };
  }

  async listarParaMapa() {
    return this.obtenerRegistros()
      .filter(tieneCoordenadasValidas)
      .map(proyectarPuntoMapa)
      .sort((a, b) => compararTextoEs(a.nombre, b.nombre) || String(a.cod_entidad).localeCompare(String(b.cod_entidad)));
  }

  async listarFiltros() {
    const provincias = new Map();
    const localidades = new Map();

    for (const registro of this.obtenerRegistros()) {
      const ent = proyectarResultadoBusqueda(registro);
      if (ent.provincia.codigo && !provincias.has(ent.provincia.codigo)) {
        provincias.set(ent.provincia.codigo, {
          codigo: ent.provincia.codigo,
          nombre: ent.provincia.nombre,
        });
      }
      if (ent.localidad.codigo && !localidades.has(ent.localidad.codigo)) {
        localidades.set(ent.localidad.codigo, {
          codigo: ent.localidad.codigo,
          nombre: ent.localidad.nombre,
          provincia_codigo: ent.provincia.codigo,
        });
      }
    }

    return {
      provincias: [...provincias.values()].sort(
        (a, b) => compararTextoEs(a.nombre, b.nombre) || String(a.codigo).localeCompare(String(b.codigo)),
      ),
      localidades: [...localidades.values()].sort(
        (a, b) => compararTextoEs(a.nombre, b.nombre) || String(a.codigo).localeCompare(String(b.codigo)),
      ),
    };
  }
}

/**
 * Repositorio de solo lectura respaldado por el archivo JSON compartido (`LOCAL_DB_FILE`),
 * releyendo el snapshot en cada consulta para reflejar las cargas realizadas desde la API de Carga.
 */
export class RepositorioArchivo extends RepositorioMemoria {
  constructor(rutaArchivo) {
    super([]);
    this.tipo = 'archivo';
    this.rutaArchivo = path.resolve(rutaArchivo);
  }

  obtenerRegistros() {
    try {
      return leerSnapshotArchivo(this.rutaArchivo).entidades;
    } catch (e) {
      throw new ErrorRepositorio('ERROR_ALMACEN', `No se pudo leer el almacén local: ${e.message}`);
    }
  }
}
