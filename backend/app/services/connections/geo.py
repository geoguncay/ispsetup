"""
Geolocalización offline de IPs públicas con una base MaxMind/DB-IP en formato .mmdb.

Sin base configurada (GEOIP_CITY_DB_PATH vacío o archivo inexistente) el lookup devuelve None:
las conexiones se muestran como "sin ubicar" en vez de fallar. No se llama a servicios externos,
para no enviar IPs de clientes a terceros.
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class GeoPoint:
    country_code: str | None
    country_name: str | None
    city: str | None
    latitude: float
    longitude: float


def _describe_load_error(path: str, exc: Exception) -> str:
    if isinstance(exc, ModuleNotFoundError):
        return "Falta el paquete 'maxminddb' en el contenedor: reconstruye la imagen de la API."
    if isinstance(exc, FileNotFoundError):
        return f"No existe el archivo {path} dentro del contenedor."
    return f"No se pudo abrir {path}: {exc}"


class GeoIpLookup:
    """Envoltorio perezoso del lector .mmdb. Thread-safe para uso desde FastAPI."""

    def __init__(self, path: str) -> None:
        self._path = path
        self._reader = None
        self._lock = threading.Lock()
        self._load_failed = False
        # Motivo legible de por qué no hay base (para mostrarlo en la UI); None si está cargada.
        self.error: str | None = None

    @property
    def available(self) -> bool:
        return self._get_reader() is not None

    def _get_reader(self):
        if self._reader is not None or self._load_failed:
            return self._reader
        with self._lock:
            if self._reader is None and not self._load_failed:
                try:
                    import maxminddb  # import tardío: la dependencia es opcional en runtime

                    self._reader = maxminddb.open_database(self._path)
                except Exception as exc:  # archivo ausente, formato inválido o paquete no instalado
                    logger.warning("GeoIP no disponible (%s): %s", self._path, exc)
                    self.error = _describe_load_error(self._path, exc)
                    self._load_failed = True
        return self._reader

    def lookup(self, ip: str) -> GeoPoint | None:
        reader = self._get_reader()
        if reader is None:
            return None
        try:
            record = reader.get(ip)
        except (ValueError, TypeError):
            return None
        if not record:
            return None
        location = record.get("location") or {}
        lat, lng = location.get("latitude"), location.get("longitude")
        if lat is None or lng is None:
            return None
        country = record.get("country") or {}
        city = record.get("city") or {}
        return GeoPoint(
            country_code=country.get("iso_code"),
            country_name=(country.get("names") or {}).get("es") or (country.get("names") or {}).get("en"),
            city=(city.get("names") or {}).get("es") or (city.get("names") or {}).get("en"),
            latitude=float(lat),
            longitude=float(lng),
        )


@lru_cache(maxsize=1)
def get_geoip() -> GeoIpLookup:
    return GeoIpLookup(settings.GEOIP_CITY_DB_PATH)


@lru_cache(maxsize=65536)
def cached_lookup(ip: str) -> GeoPoint | None:
    return get_geoip().lookup(ip)
