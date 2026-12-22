"""
Lectura y agregación de /ip/firewall/connection para el mapa de Conexiones.

Cada conexión se cuenta una vez por su extremo remoto (la IP pública): si el origen es un
cliente de la LAN, el remoto es el destino; si la conexión entra desde Internet, es el origen.
Las conexiones sin IP pública (LAN↔LAN, IPv6, multicast) se descartan.
"""
from __future__ import annotations

import ipaddress
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from app.services.connections.geo import GeoPoint, cached_lookup


def _split_address(value: str) -> str | None:
    """Devuelve la IP IPv4 de 'ip:puerto' o 'ip'. IPv6 y valores vacíos → None."""
    if not value:
        return None
    if value.count(":") > 1:  # IPv6 (o [ipv6]:puerto): fuera de alcance
        return None
    return value.split(":", 1)[0]


def _is_public(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return addr.version == 4 and addr.is_global


@dataclass
class RemoteEndpoint:
    ip: str
    protocol: str
    count: int = 0
    orig_bytes: int = 0
    repl_bytes: int = 0


@dataclass
class ConnectionsSummary:
    total_connections: int = 0
    remote_connections: int = 0
    unlocated_connections: int = 0
    by_country: dict[str, dict] = field(default_factory=dict)
    by_city: list[dict] = field(default_factory=list)
    protocols: Counter = field(default_factory=Counter)
    top_remotes: list[dict] = field(default_factory=list)


def remote_ip_of(conn: dict) -> tuple[str | None, str]:
    """(ip_remota, protocolo) de una conexión, o (None, _) si no tiene extremo público."""
    protocol = str(conn.get("protocol", "") or "other")
    src = _split_address(str(conn.get("src-address", "") or ""))
    dst = _split_address(str(conn.get("dst-address", "") or ""))
    if dst and _is_public(dst):
        return dst, protocol
    if src and _is_public(src):
        return src, protocol
    return None, protocol


def summarize_connections(connections: list[dict], top_n: int = 25) -> ConnectionsSummary:
    summary = ConnectionsSummary(total_connections=len(connections))
    remotes: dict[str, RemoteEndpoint] = {}

    for conn in connections:
        ip, protocol = remote_ip_of(conn)
        if ip is None:
            continue
        summary.remote_connections += 1
        summary.protocols[protocol] += 1
        ep = remotes.get(ip)
        if ep is None:
            ep = remotes[ip] = RemoteEndpoint(ip=ip, protocol=protocol)
        ep.count += 1
        ep.orig_bytes += _to_int(conn.get("orig-bytes"))
        ep.repl_bytes += _to_int(conn.get("repl-bytes"))

    countries: dict[str, dict] = defaultdict(lambda: {"name": None, "count": 0, "ips": 0})
    cities: dict[tuple, dict] = {}

    for ip, ep in remotes.items():
        geo: GeoPoint | None = cached_lookup(ip)
        if geo is None:
            summary.unlocated_connections += ep.count
            continue
        code = geo.country_code or "??"
        bucket = countries[code]
        bucket["name"] = geo.country_name or code
        bucket["count"] += ep.count
        bucket["ips"] += 1
        key = (round(geo.latitude, 2), round(geo.longitude, 2), geo.city or "")
        city = cities.get(key)
        if city is None:
            city = cities[key] = {
                "latitude": geo.latitude, "longitude": geo.longitude,
                "city": geo.city, "country_code": code, "count": 0, "ips": 0,
            }
        city["count"] += ep.count
        city["ips"] += 1

    summary.by_country = dict(countries)
    summary.by_city = sorted(cities.values(), key=lambda c: c["count"], reverse=True)
    summary.top_remotes = [
        {"ip": ep.ip, "protocol": ep.protocol, "count": ep.count,
         "orig_bytes": ep.orig_bytes, "repl_bytes": ep.repl_bytes}
        for ep in sorted(remotes.values(), key=lambda e: e.count, reverse=True)[:top_n]
    ]
    return summary


def _to_int(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0
