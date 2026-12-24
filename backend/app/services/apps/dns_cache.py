"""Lectura de la caché DNS de RouterOS: convierte IP de destino en nombre de dominio.

Cada entrada de `/ip/dns/cache` tiene `name` (el nombre consultado), `type` (A, AAAA, CNAME…) y
`data` (la IP para A/AAAA, el nombre canónico para CNAME). Las entradas A/AAAA dan la IP y los
CNAME permiten recuperar los alias que llevan a esa misma IP.
"""
from app.services.apps.catalog import RULES, _domain_matches, normalize_domain

ADDRESS_RECORD_TYPES = {"A", "AAAA"}


def _domain_priority(domain: str) -> tuple[int, str]:
    """Orden estable que favorece dominios reconocidos por reglas específicas."""
    for index, rule in enumerate(RULES):
        if any(_domain_matches(domain, suffix) for suffix in rule.domains):
            return index, domain
    return len(RULES), domain


def build_ip_domain_map(rows) -> dict[str, str]:
    """{ip: dominio} a partir de las filas de `/ip/dns/cache/print`.

    Si varios nombres resuelven a la misma IP, se prefiere una regla específica del catálogo;
    los empates y los dominios desconocidos se resuelven alfabéticamente para no depender del
    orden variable que entrega RouterOS.
    Los CNAME se siguen hacia atrás para incluir los alias que terminan en una dirección A/AAAA.
    Las filas sin IP o nombre se ignoran.
    """
    address_rows: list[tuple[str, str]] = []
    aliases_by_target: dict[str, set[str]] = {}
    for row in rows:
        record_type = str(row.get("type", "")).upper()
        domain = normalize_domain(row.get("name"))
        target = normalize_domain(row.get("data"))
        if not domain or not target:
            continue
        if record_type in ADDRESS_RECORD_TYPES:
            address_rows.append((str(row.get("data", "")).strip(), domain))
        elif record_type == "CNAME":
            aliases_by_target.setdefault(target, set()).add(domain)

    mapping: dict[str, str] = {}
    for ip, canonical in address_rows:
        if not ip:
            continue
        # Follow reverse CNAME links; the visited set prevents malformed cycles from looping.
        candidates = {canonical}
        frontier = [canonical]
        while frontier:
            target = frontier.pop()
            for alias in aliases_by_target.get(target, ()):
                if alias not in candidates:
                    candidates.add(alias)
                    frontier.append(alias)
        for domain in candidates:
            current = mapping.get(ip)
            if current is None or _domain_priority(domain) < _domain_priority(current):
                mapping[ip] = domain
    return mapping


def read_dns_cache(api) -> dict[str, str]:
    """Lee la caché DNS del router y devuelve el mapa IP → dominio."""
    return build_ip_domain_map(api.path("/ip/dns/cache"))
