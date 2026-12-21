/**
 * Almacén persistente sobre Supabase.
 *
 * Invoca las funciones RPC definidas en `db/schema.sql` (`cargar_fuente`, `borrar_almacen`,
 * `estado_almacen`) a través de PostgREST utilizando la clave `service_role`, que solo
 * se usa en el servidor y nunca se expone al navegador.
 */
import { ErrorAlmacen } from './almacen-memoria.mjs';

/**
 * Cliente RPC de Supabase que implementa el contrato de almacén de la API de Carga.
 */
export class AlmacenSupabase {
  /**
   * @param {object} opciones Configuración de conexión.
   * @param {string} opciones.url URL base del proyecto Supabase (sin barra final).
   * @param {string} opciones.clave Clave `service_role` de Supabase.
   * @param {Function} [opciones.fetchFn=fetch] Implementación de `fetch` (inyectable para pruebas).
   */
  constructor({ url, clave, fetchFn = fetch }) {
    this.tipo = 'supabase'; this.url = url; this.clave = clave; this.fetchFn = fetchFn;
  }

  /**
   * Ejecuta una función almacenada (RPC) en PostgREST y traduce los errores SQL/HTTP a `ErrorAlmacen`.
   *
   * @param {string} nombre Nombre de la función SQL en Supabase.
   * @param {object} [cuerpo={}] Parámetros JSON de entrada para la función RPC.
   * @returns {Promise<any>} Respuesta JSON deserializada de Supabase.
   * @throws {ErrorAlmacen} Ante fallos de red, autenticación, esquema no instalado o fuente duplicada.
   */
  async rpc(nombre, cuerpo = {}) {
    let respuesta;
    try {
      respuesta = await this.fetchFn(`${this.url}/rest/v1/rpc/${nombre}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: this.clave, Authorization: `Bearer ${this.clave}` },
        body: JSON.stringify(cuerpo),
      });
    } catch (e) {
      throw new ErrorAlmacen('SIN_CONEXION', `No se pudo conectar con Supabase: ${e.message}`);
    }
    const texto = await respuesta.text();
    let datos = null;
    try { datos = texto ? JSON.parse(texto) : null; } catch { /* respuesta no JSON */ }
    if (!respuesta.ok) {
      const mensaje = datos?.message ?? texto.slice(0, 200);
      if (mensaje === 'FUENTE_YA_CARGADA') throw new ErrorAlmacen('FUENTE_YA_CARGADA', 'La fuente ya está cargada. Borre el almacén antes de volver a cargarla.');
      if (respuesta.status === 404 || datos?.code === 'PGRST202') throw new ErrorAlmacen('ESQUEMA_NO_INSTALADO', 'Faltan las funciones SQL en Supabase: ejecute db/schema.sql en el SQL Editor.');
      if (respuesta.status === 401 || respuesta.status === 403) throw new ErrorAlmacen('CLAVE_NO_VALIDA', 'Supabase rechazó la clave: compruebe SUPABASE_SERVICE_ROLE_KEY.');
      throw new ErrorAlmacen('ERROR_ALMACEN', `Supabase respondió ${respuesta.status}: ${mensaje}`);
    }
    return datos;
  }

  /** Consulta el estado agregado del almacén remoto mediante `estado_almacen`. */
  async estado() { return { almacen: this.tipo, ...(await this.rpc('estado_almacen')) }; }

  /** Inserta atómicamente todas las entidades de una fuente mediante `cargar_fuente`. */
  async cargar(fuente, entidades) { return this.rpc('cargar_fuente', { p_fuente: fuente, p_entidades: entidades }); }

  /** Elimina todos los datos cargados en Supabase mediante `borrar_almacen`. */
  async borrar() { return this.rpc('borrar_almacen'); }
}
