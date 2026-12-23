"""Diagnóstico remoto ejecutado desde un router MikroTik: ping, traceroute, Torch y estado de una IP.

Todas las operaciones son de solo lectura sobre la configuración del router. Los parámetros
se validan aquí (direcciones, interfaces, límites) para no mandar al router valores arbitrarios
ni dejar herramientas corriendo más de la cuenta.
"""
from __future__ import annotations

import ipaddress
import re
from collections import defaultdict

from librouteros.query import Key

MAX_PING_COUNT = 20
MAX_PING_SIZE = 1500
MAX_TRACEROUTE_HOPS = 30
MAX_TORCH_SECONDS = 10
TORCH_TOP_FLOWS = 30

_HOSTNAME_RE = re.compile(r"^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$")
_INTERFACE_RE = re.compile(r"^[\w.\-<>@ ]{1,64}$")
_DURATION_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|us|s|m|h)")


class DiagnosticError(ValueError):
    """Parámetro inválido para una herramienta de diagnóstico."""


def validate_target(value: str, allow_hostname: bool = True) -> str:
    """IPv4/IPv6 o nombre de dominio. Rechaza cualquier otra cosa."""
    value = (value or "").strip()
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        pass
    if allow_hostname and _HOSTNAME_RE.match(value):
        return value.lower()
    raise DiagnosticError("Dirección no válida: usa una IP o un nombre de dominio.")


def validate_ip(value: str) -> str:
    return validate_target(value, allow_hostname=False)


def validate_interface(value: str) -> str:
    value = (value or "").strip()
    if not _INTERFACE_RE.match(value):
        raise DiagnosticError("Nombre de interfaz no válido.")
    return value


def parse_duration_ms(value) -> float | None:
    """Duración de RouterOS («12ms», «1ms530us», «1s2ms», «850us») → milisegundos."""
    if value is None or value == "":
        return None
    text = str(value).strip()
    try:
        return float(text)  # ya numérico
    except ValueError:
        pass
    factors = {"h": 3_600_000, "m": 60_000, "s": 1000, "ms": 1, "us": 0.001}
    total = 0.0
    matched = False
    for number, unit in _DURATION_RE.findall(text):
        total += float(number) * factors[unit]
        matched = True
    return round(total, 3) if matched else None


def _int(value, default: int = 0) -> int:
    try:
        return int(str(value).rstrip("%"))
    except (TypeError, ValueError):
        return default


# ---------------------------------------------------------------------------------------------
# Ping
# ---------------------------------------------------------------------------------------------

def run_ping(api, address: str, count: int = 5, size: int = 64, src_address: str | None = None) -> dict:
    address = validate_target(address)
    count = max(1, min(int(count), MAX_PING_COUNT))
    size = max(28, min(int(size), MAX_PING_SIZE))
    params = {"address": address, "count": str(count), "size": str(size)}
    if src_address:
        params["src-address"] = validate_ip(src_address)

    replies = []
    for row in api("/ping", **params):
        seq = row.get("seq")
        if seq is None:
            continue
        rtt = parse_duration_ms(row.get("time"))
        replies.append({
            "seq": _int(seq),
            "host": row.get("host"),
            "size": _int(row.get("size"), size),
            "ttl": _int(row.get("ttl")) if row.get("ttl") is not None else None,
            "rtt_ms": rtt,
            "status": row.get("status") or ("ok" if rtt is not None else "timeout"),
        })

    # Una fila por secuencia (RouterOS repite filas al actualizar); se queda la última.
    by_seq = {r["seq"]: r for r in replies}
    replies = [by_seq[k] for k in sorted(by_seq)]
    rtts = [r["rtt_ms"] for r in replies if r["rtt_ms"] is not None]
    sent = len(replies) or count
    received = len(rtts)
    return {
        "address": address,
        "sent": sent,
        "received": received,
        "loss_percent": round(100 * (sent - received) / sent, 1) if sent else 100.0,
        "min_ms": min(rtts) if rtts else None,
        "avg_ms": round(sum(rtts) / len(rtts), 3) if rtts else None,
        "max_ms": max(rtts) if rtts else None,
        "replies": replies,
    }


# ---------------------------------------------------------------------------------------------
# Traceroute
# ---------------------------------------------------------------------------------------------

def run_traceroute(api, address: str, max_hops: int = 20, count: int = 3) -> dict:
    address = validate_target(address)
    max_hops = max(1, min(int(max_hops), MAX_TRACEROUTE_HOPS))
    count = max(1, min(int(count), 5))
    rows = list(api("/tool/traceroute", address=address, count=str(count), **{"max-hops": str(max_hops), "timeout": "1s"}))

    # RouterOS envía el listado completo de saltos en cada «sección» (actualización); vale la última.
    sections: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        sections[str(row.get(".section", "0"))].append(row)
    last = sections[max(sections, key=lambda k: _int(k))] if sections else []

    hops = []
    for index, row in enumerate(last, start=1):
        hops.append({
            "hop": index,
            "address": row.get("address") or None,
            "loss_percent": float(_int(row.get("loss"))),
            "sent": _int(row.get("sent")),
            "last_ms": parse_duration_ms(row.get("last")),
            "avg_ms": parse_duration_ms(row.get("avg")),
            "best_ms": parse_duration_ms(row.get("best")),
            "worst_ms": parse_duration_ms(row.get("worst")),
            "status": row.get("status") or None,
        })
    return {"address": address, "hops": hops}


# ---------------------------------------------------------------------------------------------
# Torch
# ---------------------------------------------------------------------------------------------

def run_torch(api, interface: str, seconds: int = 5, ip_filter: str | None = None) -> dict:
    """Tráfico en vivo por flujo en una interfaz. Con `ip_filter` solo los flujos de esa IP.

    tx/rx son bits por segundo desde el punto de vista de la interfaz (rx: entra al router).
    """
    interface = validate_interface(interface)
    seconds = max(1, min(int(seconds), MAX_TORCH_SECONDS))
    ip = validate_ip(ip_filter) if ip_filter else None
    params = {
        "interface": interface,
        "duration": f"{seconds}s",
        "src-address": "0.0.0.0/0",
        "dst-address": "0.0.0.0/0",
        "ip-protocol": "any",
        "port": "any",
    }

    flows: dict[tuple, dict] = {}
    timeline: dict[str, dict] = {}
    for row in api("/tool/torch", **params):
        src = str(row.get("src-address") or "").split("/")[0]
        dst = str(row.get("dst-address") or "").split("/")[0]
        if ip and ip not in (src, dst):
            continue
        section = str(row.get(".section", "0"))
        tx = _int(row.get("tx"))
        rx = _int(row.get("rx"))
        point = timeline.setdefault(section, {"tx_bps": 0, "rx_bps": 0})
        point["tx_bps"] += tx
        point["rx_bps"] += rx

        key = (src, dst, row.get("ip-protocol"), row.get("src-port"), row.get("dst-port"))
        flow = flows.setdefault(key, {
            "src_address": src or None,
            "dst_address": dst or None,
            "protocol": row.get("ip-protocol") or None,
            "src_port": row.get("src-port") or None,
            "dst_port": row.get("dst-port") or None,
            "tx_bps": 0, "rx_bps": 0, "peak_tx_bps": 0, "peak_rx_bps": 0, "samples": 0,
        })
        flow["tx_bps"] += tx
        flow["rx_bps"] += rx
        flow["peak_tx_bps"] = max(flow["peak_tx_bps"], tx)
        flow["peak_rx_bps"] = max(flow["peak_rx_bps"], rx)
        flow["samples"] += 1

    samples = max(len(timeline), 1)
    result_flows = []
    for flow in flows.values():
        # Promedio sobre toda la captura: un flujo que aparece 1 de 5 segundos pesa 1/5.
        flow["tx_bps"] = round(flow["tx_bps"] / samples)
        flow["rx_bps"] = round(flow["rx_bps"] / samples)
        result_flows.append(flow)
    result_flows.sort(key=lambda f: f["tx_bps"] + f["rx_bps"], reverse=True)

    ordered = [timeline[k] for k in sorted(timeline, key=_int)]
    return {
        "interface": interface,
        "seconds": seconds,
        "ip_filter": ip,
        "total_flows": len(result_flows),
        "flows": result_flows[:TORCH_TOP_FLOWS],
        "timeline": ordered,
        "avg_tx_bps": round(sum(p["tx_bps"] for p in ordered) / samples),
        "avg_rx_bps": round(sum(p["rx_bps"] for p in ordered) / samples),
    }


# ---------------------------------------------------------------------------------------------
# Interfaces y estado de una IP
# ---------------------------------------------------------------------------------------------

_RATE_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*([GMK]?)bps", re.IGNORECASE)
_RATE_TO_MBPS = {"G": 1000.0, "M": 1.0, "K": 0.001, "": 1.0}


def parse_rate_mbps(raw) -> int | None:
    """Convierte la velocidad de RouterOS ('1Gbps', '100Mbps', '2.5Gbps') a Mbps. None si no se reconoce."""
    match = _RATE_RE.match(str(raw or ""))
    if not match:
        return None
    mbps = round(float(match.group(1)) * _RATE_TO_MBPS[match.group(2).upper()])
    return int(mbps) if mbps > 0 else None


def list_interfaces(api) -> list[dict]:
    # La velocidad de enlace (p. ej. 1Gbps) solo existe en los puertos ethernet; el resto queda en None.
    link_speeds: dict[str, int | None] = {}
    try:
        for row in api.path("/interface/ethernet"):
            link_speeds[row.get("name")] = parse_rate_mbps(row.get("rate"))
    except Exception:  # el router puede no exponer el submenú ethernet; la lista básica sigue sirviendo
        link_speeds = {}

    out = []
    for row in api.path("/interface"):
        name = row.get("name")
        out.append({
            "name": name,
            "type": row.get("type"),
            "running": str(row.get("running")).lower() in ("true", "yes"),
            "disabled": str(row.get("disabled")).lower() in ("true", "yes"),
            "comment": row.get("comment") or None,
            "speed_mbps": link_speeds.get(name),
        })
    return [i for i in out if i["name"]]


def _find(api, path: str, key: str, value: str) -> list[dict]:
    return list(api.path(path).select().where(Key(key) == value))


def ip_status(api, ip: str) -> dict:
    """Dónde aparece una IP en el router: ARP, DHCP, sesión PPP, cola y address-lists."""
    ip = validate_ip(ip)
    arp = _find(api, "/ip/arp", "address", ip)
    leases = _find(api, "/ip/dhcp-server/lease", "address", ip)
    ppp = _find(api, "/ppp/active", "address", ip)
    queues = _find(api, "/queue/simple", "target", f"{ip}/32")
    lists = _find(api, "/ip/firewall/address-list", "address", ip)

    def rate_pair(value) -> dict | None:
        if not value or "/" not in str(value):
            return None
        up, down = str(value).split("/", 1)
        return {"up_bps": _int(up), "down_bps": _int(down)}

    return {
        "ip": ip,
        "arp": [{
            "mac": a.get("mac-address"), "interface": a.get("interface"),
            "complete": str(a.get("complete", "")).lower() in ("true", "yes"),
            "dynamic": str(a.get("dynamic", "")).lower() in ("true", "yes"),
        } for a in arp],
        "dhcp": [{
            "mac": lease.get("mac-address"), "host_name": lease.get("host-name"),
            "status": lease.get("status"), "server": lease.get("server"),
            "expires_after": lease.get("expires-after"), "rate_limit": lease.get("rate-limit"),
        } for lease in leases],
        "ppp": [{
            "name": s.get("name"), "service": s.get("service"), "caller_id": s.get("caller-id"),
            "uptime": s.get("uptime"),
        } for s in ppp],
        "queues": [{
            "name": q.get("name"), "max_limit": q.get("max-limit"), "rate": rate_pair(q.get("rate")),
            "disabled": str(q.get("disabled", "")).lower() in ("true", "yes"),
            "parent": q.get("parent"),
        } for q in queues],
        "address_lists": sorted({entry.get("list") for entry in lists if entry.get("list")}),
    }
