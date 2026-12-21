"""
Definición en Python del esquema global canónico del Buscador de ONGD.

Este módulo actúa como referencia de tipos (dataclasses y enumeraciones) para
la estructura unificada de entidades, localidades y provincias compartida por
los extractores, la capa de persistencia y las APIs del proyecto.
"""

from dataclasses import dataclass
from enum import Enum


class Ambito(str, Enum):
    """Enumeración de los 12 ámbitos de actuación normalizados del esquema global."""

    MAYORES = "MAYORES"
    DISCAPACIDAD = "DISCAPACIDAD"
    SALUD_MENTAL = "SALUD_MENTAL"
    INFANCIA_Y_JUVENTUD = "INFANCIA_Y_JUVENTUD"
    MUJER = "MUJER"
    MIGRACION = "MIGRACION"
    INCLUSION_SOCIAL = "INCLUSION_SOCIAL"
    EDUCACION_Y_FORMACION = "EDUCACION_Y_FORMACION"
    EMPLEO_E_INSERCION_LABORAL = "EMPLEO_E_INSERCION_LABORAL"
    SALUD_Y_ATENCION_SOCIOSANITARIA = "SALUD_Y_ATENCION_SOCIOSANITARIA"
    VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA = (
        "VOLUNTARIADO_Y_PARTICIPACION_COMUNITARIA"
    )
    CULTURA_Y_DESARROLLO_COMUNITARIO = (
        "CULTURA_Y_DESARROLLO_COMUNITARIO"
    )


@dataclass
class Provincia:
    """Representa una provincia española dentro del esquema global."""

    codigo: str  # Código oficial INE de la provincia (2 dígitos)
    nombre: str  # Nombre oficial de la provincia


@dataclass
class Localidad:
    """Representa una localidad o municipio perteneciente a una provincia."""

    codigo: str              # Código identificador de la localidad (p. ej. código INE)
    nombre: str              # Nombre de la localidad
    en_provincia: Provincia  # Provincia a la que pertenece la localidad


@dataclass
class Entidad:
    """Representa una entidad o centro ONGD normalizado en el esquema global."""

    cod_entidad: str             # Identificador único con prefijo de fuente (CAT:..., CV:..., CAN:...)
    nombre: str                  # Nombre oficial o razón social de la entidad
    ambito: Ambito | None        # Ámbito de actuación principal o None si no se pudo clasificar
    direccion: str               # Dirección postal (puede venir vacía/nula en casos excepcionales)
    codigo_postal: str | None    # Código postal de 5 dígitos o None
    longitud: float | None       # Coordenada geográfica de longitud (WGS84) o None
    latitud: float | None        # Coordenada geográfica de latitud (WGS84) o None
    descripcion: str | None      # Descripción de actividad o servicios, o None
    contacto: str | None         # Teléfonos y/o correos de contacto normalizados, o None
    url: str | None              # Sitio web o perfil social normalizado, o None
    en_localidad: Localidad      # Localidad (con su provincia) donde se ubica la entidad