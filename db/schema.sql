-- =============================================================================
-- Almacén de datos del Buscador de ONGD (Supabase / PostgreSQL).
-- Esquema global: Entidad -> Localidad -> Provincia, con el enum Ambito.
-- Script idempotente: se puede ejecutar completo más de una vez en el
-- SQL Editor de Supabase (SQL Editor -> New query -> pegar -> Run).
-- =============================================================================

-- Tipo enumerado con los 12 ámbitos de actuación normalizados del esquema global.
-- El bloque DO evita errores si el tipo ya fue creado en una ejecución previa.
do $$ begin
  create type ambito as enum (
    'MAYORES', 'DISCAPACIDAD', 'SALUD_MENTAL', 'INFANCIA_Y_JUVENTUD', 'MUJER', 'MIGRACION',
    'INCLUSION_SOCIAL', 'EDUCACION_Y_FORMACION', 'EMPLEO_E_INSERCION_LABORAL',
    'SALUD_Y_ATENCION_SOCIOSANITARIA', 'VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA',
    'CULTURA_Y_DESARROLLO_COMUNITARIO'
  );
exception when duplicate_object then null; end $$;

-- Tabla de provincias (código oficial INE de 2 dígitos como clave primaria).
create table if not exists provincia (
  codigo text primary key,
  nombre text not null
);

-- Tabla de localidades/municipios vinculada a su provincia correspondiente.
create table if not exists localidad (
  codigo           text primary key,
  nombre           text not null,
  provincia_codigo text not null references provincia (codigo)
);

-- Tabla principal de entidades/centros ONGD normalizados procedentes de CAT, CV y CAN.
create table if not exists entidad (
  cod_entidad     text primary key,                    -- con prefijo de fuente: CAT:612, CV:1491, CAN:...
  nombre          text not null,
  ambito          ambito,
  direccion       text,                                 -- admite NULL: 8 centros de la Comunitat Valenciana no la traen
  codigo_postal   text,
  longitud        double precision check (longitud between -180 and 180), -- coordenada WGS84 validada
  latitud         double precision check (latitud between -90 and 90),    -- coordenada WGS84 validada
  descripcion     text,
  contacto        text,
  url             text,
  localidad_codigo text not null references localidad (codigo),
  fuente          text not null check (fuente in ('CAT', 'CV', 'CAN'))
);
-- Limpieza retrocompatible por si existía la columna altitud de versiones anteriores.
alter table entidad drop column if exists altitud;
-- Índices para acelerar las consultas de la API de Búsqueda (por localidad, CP y ámbito).
create index if not exists entidad_localidad_idx on entidad (localidad_codigo);
create index if not exists entidad_codigo_postal_idx on entidad (codigo_postal);
create index if not exists entidad_ambito_idx on entidad (ambito);

-- Tabla de control de cargas: una fila por fuente cargada.
-- Actúa como cerrojo para impedir cargar dos veces la misma fuente sin borrar antes.
create table if not exists carga_fuente (
  fuente    text primary key check (fuente in ('CAT', 'CV', 'CAN')),
  cargada_en timestamptz not null default now(),
  cargados  integer not null default 0
);

-- Seguridad a nivel de fila (RLS): solo el servidor (service_role) accede mediante RPCs.
-- Para la API de búsqueda se añadirán políticas de lectura si se consulta directamente.
alter table provincia enable row level security;
alter table localidad enable row level security;
alter table entidad enable row level security;
alter table carga_fuente enable row level security;

-- -----------------------------------------------------------------------------
-- RPC: cargar_fuente(p_fuente, p_entidades)
-- Carga una fuente completa en una sola transacción atómica (o entra todo o nada).
-- Parámetros:
--   p_fuente    : código de la fuente ('CAT', 'CV' o 'CAN').
--   p_entidades : array JSONB de entidades con estructura canónica.
-- Devuelve JSONB con el conteo de registros insertados y posibles conflictos de
-- nombre en localidades ya existentes.
-- Errores lanzados (SQLSTATE P0001): FUENTE_DESCONOCIDA, ENTIDADES_NO_ES_UNA_LISTA,
-- FUENTE_YA_CARGADA.
-- -----------------------------------------------------------------------------
create or replace function cargar_fuente(p_fuente text, p_entidades jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n_prov integer; n_loc integer; n_ent integer; n_conf integer;
begin
  -- Validación de parámetros de entrada.
  if p_fuente is null or p_fuente not in ('CAT', 'CV', 'CAN') then
    raise exception 'FUENTE_DESCONOCIDA' using errcode = 'P0001';
  end if;
  if p_entidades is null or jsonb_typeof(p_entidades) <> 'array' then
    raise exception 'ENTIDADES_NO_ES_UNA_LISTA' using errcode = 'P0001';
  end if;

  -- Adquisición del cerrojo de fuente: falla si la fuente ya está cargada.
  begin
    insert into carga_fuente (fuente) values (p_fuente);
  exception when unique_violation then
    raise exception 'FUENTE_YA_CARGADA' using errcode = 'P0001';
  end;

  -- Inserción idempotente de provincias referenciadas por las entidades.
  insert into provincia (codigo, nombre)
  select distinct on (e -> 'en_localidad' -> 'en_provincia' ->> 'codigo')
         e -> 'en_localidad' -> 'en_provincia' ->> 'codigo',
         e -> 'en_localidad' -> 'en_provincia' ->> 'nombre'
  from jsonb_array_elements(p_entidades) e
  on conflict (codigo) do nothing;
  get diagnostics n_prov = row_count;

  -- Inserción idempotente de localidades referenciadas por las entidades.
  insert into localidad (codigo, nombre, provincia_codigo)
  select distinct on (e -> 'en_localidad' ->> 'codigo')
         e -> 'en_localidad' ->> 'codigo',
         e -> 'en_localidad' ->> 'nombre',
         e -> 'en_localidad' -> 'en_provincia' ->> 'codigo'
  from jsonb_array_elements(p_entidades) e
  on conflict (codigo) do nothing;
  get diagnostics n_loc = row_count;

  -- Localidades que ya existían con otro nombre (p. ej. códigos no INE de otra fuente): se avisa, no se pisan.
  select count(distinct l.codigo) into n_conf
  from jsonb_array_elements(p_entidades) e
  join localidad l on l.codigo = e -> 'en_localidad' ->> 'codigo'
  where lower(l.nombre) <> lower(e -> 'en_localidad' ->> 'nombre');

  -- Inserción de entidades haciendo cast explícito al enum `ambito` y a `double precision`.
  insert into entidad (cod_entidad, nombre, ambito, direccion, codigo_postal, longitud, latitud,
                       descripcion, contacto, url, localidad_codigo, fuente)
  select e ->> 'cod_entidad', e ->> 'nombre', (e ->> 'ambito')::ambito, e ->> 'direccion',
         e ->> 'codigo_postal', (e ->> 'longitud')::double precision, (e ->> 'latitud')::double precision,
         e ->> 'descripcion', e ->> 'contacto', e ->> 'url', e -> 'en_localidad' ->> 'codigo', p_fuente
  from jsonb_array_elements(p_entidades) e;
  get diagnostics n_ent = row_count;

  -- Actualiza el registro de control con el número real de entidades insertadas.
  update carga_fuente set cargados = n_ent where fuente = p_fuente;

  return jsonb_build_object('entidades', n_ent, 'localidades', n_loc, 'provincias', n_prov,
                            'localidades_con_nombre_distinto', n_conf);
end $$;

-- -----------------------------------------------------------------------------
-- RPC: borrar_almacen()
-- Borra todo el almacén (entidad, localidad, provincia y carga_fuente) y libera
-- los cerrojos para permitir nuevas cargas. Devuelve los conteos previos al borrado.
-- -----------------------------------------------------------------------------
create or replace function borrar_almacen()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  resultado jsonb;
begin
  select jsonb_build_object(
    'entidades', (select count(*) from entidad),
    'localidades', (select count(*) from localidad),
    'provincias', (select count(*) from provincia),
    'fuentes', (select count(*) from carga_fuente)) into resultado;
  truncate table entidad, localidad, provincia, carga_fuente;
  return resultado;
end $$;

-- -----------------------------------------------------------------------------
-- RPC: estado_almacen()
-- Consulta el estado actual del almacén: fuentes cargadas (con fecha y conteo)
-- y totales de entidades, localidades y provincias almacenadas.
-- -----------------------------------------------------------------------------
create or replace function estado_almacen()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'fuentes', coalesce((select jsonb_agg(jsonb_build_object('fuente', fuente, 'cargada_en', cargada_en, 'cargados', cargados) order by fuente) from carga_fuente), '[]'::jsonb),
    'totales', jsonb_build_object(
      'entidades', (select count(*) from entidad),
      'localidades', (select count(*) from localidad),
      'provincias', (select count(*) from provincia)));
$$;

-- Restricción de permisos de ejecución: solo el rol `service_role` del backend puede invocar las RPCs.
revoke all on function cargar_fuente(text, jsonb) from public, anon, authenticated;
revoke all on function borrar_almacen() from public, anon, authenticated;
revoke all on function estado_almacen() from public, anon, authenticated;
grant execute on function cargar_fuente(text, jsonb) to service_role;
grant execute on function borrar_almacen() to service_role;
grant execute on function estado_almacen() to service_role;
