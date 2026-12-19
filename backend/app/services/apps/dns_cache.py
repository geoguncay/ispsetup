"""Lectura de la caché DNS de RouterOS: convierte IP de destino en nombre de dominio.

Cada entrada de `/ip/dns/cache` tiene `name` (el nombre consultado), `type` (A, AAAA, CNAME…) y
`data` (la IP para A/AAAA, el nombre canónico para CNAME). Solo las entradas A y AAAA sirven para
mapear una IP de conexión a un dominio.
"""
from app.services.apps.catalog import normalize_domain

ADDRESS_RECORD_TYPES = {"A", "AAAA"}


def build_ip_domain_map(rows) -> dict[str, str]:
    """{ip: dominio} a partir de las filas de `/ip/dns/cache/print`.

    Si varios nombres resuelven a la misma IP, se queda el primero que aparezca.
    Las filas que no son A/AAAA, sin IP o sin nombre se ignoran.
    """
    mapping: dict[str, str] = {}
    for row in rows:
        record_type = str(row.get("type", "")).upper()
        if record_type not in ADDRESS_RECORD_TYPES:
            continue
        ip = str(row.get("data", "")).strip()
        domain = normalize_domain(row.get("name"))
        if not ip or not domain:
            continue
        mapping.setdefault(ip, domain)
    return mapping


def read_dns_cache(api) -> dict[str, str]:
    """Lee la caché DNS del router y devuelve el mapa IP → dominio."""
    return build_ip_domain_map(api.path("/ip/dns/cache"))
