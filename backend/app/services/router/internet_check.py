"""Verificación de salida real a Internet en Routers y Balanceadores MikroTik.

- Balanceadores: lee `/tool/netwatch` (las reglas `ISPSETUP` creadas por el asistente
  para cada WAN ya prueban salida externa sin añadir latencia). Distingue:
    * todas UP   → `online` (`internet_ok=True`, `wans_down=[]`)
    * algunas DOWN → `degraded` (`internet_ok=True`, `wans_down=[...]`)
    * todas DOWN → `no_internet` (`internet_ok=False`, `wans_down=[...]`)
  Si el balanceador no usa Netwatch de ISPSETUP, cae al ping redundante opcional.
- Routers: si tiene Netwatch `ISPSETUP`, lee su estado; si no, ejecuta `/tool/ping`
  ligero a 2 hosts redundantes (solo prueba el 2.º si falla el 1.º).
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_TARGETS = ("1.1.1.1", "8.8.8.8")
DEFAULT_ALERT_CONFIG: dict[str, Any] = {
    "notify_down": True,
    "notify_no_internet": True,
    "notify_wan_degraded": True,
    "notify_recovery": True,
    "internet_check_enabled": True,
    "internet_check_targets": list(DEFAULT_TARGETS),
    "internet_check_interval_seconds": 60,
}


def resolve_device_alert_config(device, *, kind: str = "router", global_cfg=None) -> dict[str, Any]:
    """Resuelve la configuración efectiva de alertas y chequeo de Internet de un equipo.

    Prioridad: `device.alert_config` (personalización por equipo) → fallback a `global_cfg`
    (solo si aún existe una configuración global previa) → valores por defecto.
    """
    base = dict(DEFAULT_ALERT_CONFIG)
    if global_cfg is not None:
        base["notify_down"] = bool(
            getattr(global_cfg, "tg_notify_lb_down" if kind == "load_balancer" else "tg_notify_router_down", True)
        )
        base["notify_no_internet"] = bool(getattr(global_cfg, "tg_notify_no_internet", True))
        base["notify_wan_degraded"] = bool(getattr(global_cfg, "tg_notify_wan_degraded", True))
        base["notify_recovery"] = bool(getattr(global_cfg, "tg_notify_recovery", True))
        base["internet_check_enabled"] = bool(getattr(global_cfg, "internet_check_enabled", True))
        raw_targets = getattr(global_cfg, "internet_check_targets", None)
        if isinstance(raw_targets, list) and raw_targets:
            base["internet_check_targets"] = [str(t).strip() for t in raw_targets if str(t).strip()] or list(DEFAULT_TARGETS)
        interval = getattr(global_cfg, "internet_check_interval_seconds", None)
        if interval:
            base["internet_check_interval_seconds"] = int(interval)

    ping_target = (getattr(device, "ping_target", None) or "").strip()
    if ping_target:
        fallback = [t for t in base["internet_check_targets"] if t != ping_target]
        base["internet_check_targets"] = [ping_target, *fallback][:5]

    stored = getattr(device, "alert_config", None)
    if isinstance(stored, dict):
        for key in ("notify_down", "notify_no_internet", "notify_wan_degraded", "notify_recovery", "internet_check_enabled"):
            if key in stored and stored[key] is not None:
                base[key] = bool(stored[key])
        if isinstance(stored.get("internet_check_targets"), list):
            cleaned = [str(t).strip() for t in stored["internet_check_targets"] if str(t).strip()][:5]
            if cleaned:
                base["internet_check_targets"] = cleaned
        if stored.get("internet_check_interval_seconds") is not None:
            try:
                base["internet_check_interval_seconds"] = max(30, min(600, int(stored["internet_check_interval_seconds"])))
            except (TypeError, ValueError):
                pass
    return base


_IFACE_IN_COMMENT_RE = re.compile(r"\(([^()]+)\)")


@dataclass
class InternetCheckResult:
    checked: bool = False
    internet_ok: bool | None = None
    wans_down: list[str] = field(default_factory=list)
    wans_up: list[str] = field(default_factory=list)
    source: str | None = None  # "netwatch" | "ping" | None
    detail: str | None = None


def _is_true(value: Any) -> bool:
    return value is True or str(value).lower() in ("true", "yes")


def _wan_label(iface: str, wan_links: list[dict] | None) -> str:
    for link in wan_links or []:
        if isinstance(link, dict) and link.get("interface") == iface:
            name = (link.get("name") or "").strip()
            return f"{iface} ({name})" if name else iface
    return iface


def evaluate_netwatch_rows(
    rows: list[dict],
    *,
    wan_links: list[dict] | None = None,
) -> InternetCheckResult | None:
    """Evalúa filas de `/tool/netwatch/print` gestionadas por ISPSETUP.

    Devuelve None si no hay reglas activas de ISPSETUP (para permitir fallback a ping).
    """
    managed = [
        row for row in rows
        if not _is_true(row.get("disabled"))
        and "ISPSETUP" in str(row.get("comment") or "")
        and str(row.get("status") or "").lower() in ("up", "down")
    ]
    if not managed:
        return None

    wans_up: list[str] = []
    wans_down: list[str] = []
    for row in managed:
        comment = str(row.get("comment") or "")
        match = _IFACE_IN_COMMENT_RE.search(comment)
        iface = match.group(1).strip() if match else (row.get("host") or "WAN")
        label = _wan_label(iface, wan_links)
        status = str(row.get("status") or "").lower()
        if status == "down":
            if label not in wans_down:
                wans_down.append(label)
        else:
            if label not in wans_up:
                wans_up.append(label)

    if not wans_down:
        return InternetCheckResult(
            checked=True,
            internet_ok=True,
            wans_up=wans_up,
            wans_down=[],
            source="netwatch",
        )
    if wans_up:
        return InternetCheckResult(
            checked=True,
            internet_ok=True,
            wans_up=wans_up,
            wans_down=wans_down,
            source="netwatch",
            detail=f"WAN sin salida a Internet: {', '.join(wans_down)}",
        )
    return InternetCheckResult(
        checked=True,
        internet_ok=False,
        wans_up=[],
        wans_down=wans_down,
        source="netwatch",
        detail=f"Todas las WAN sin salida a Internet: {', '.join(wans_down)}",
    )


def _ping_host(api, host: str, count: int = 2) -> bool | None:
    """Ejecuta `/tool/ping` en RouterOS. True=respondió, False=0% recibido, None=error API."""
    try:
        rows = list(api("/tool/ping", address=host, count=str(count), interval="0.5s"))
    except Exception as exc:
        logger.debug("Internet check: fallo al ejecutar /tool/ping a %s: %s", host, exc)
        return None
    if not rows:
        return False
    for row in rows:
        received = row.get("received")
        if received is not None:
            try:
                if int(received) > 0:
                    return True
            except (TypeError, ValueError):
                pass
        # RouterOS v6/v7 por paquete devuelve `time` / `ttl` cuando hay respuesta y `status=timeout` si falla.
        if row.get("time") or row.get("ttl"):
            return True
    return False


def check_internet_via_ping(api, targets: list[str] | tuple[str, ...] = DEFAULT_TARGETS) -> InternetCheckResult:
    """Prueba salida a Internet contra hosts redundantes (solo prueba el 2.º si falla el 1.º)."""
    clean_targets = [str(t).strip() for t in targets if str(t).strip()][:3]
    if not clean_targets:
        clean_targets = list(DEFAULT_TARGETS)

    attempted = 0
    for host in clean_targets:
        res = _ping_host(api, host, count=2)
        if res is None:
            continue
        attempted += 1
        if res is True:
            return InternetCheckResult(checked=True, internet_ok=True, source="ping")

    if attempted == 0:
        return InternetCheckResult(checked=False, internet_ok=None, source=None)

    return InternetCheckResult(
        checked=True,
        internet_ok=False,
        source="ping",
        detail=f"Sin respuesta a {' ni '.join(clean_targets)} desde RouterOS",
    )


def check_device_internet(
    api,
    *,
    wan_links: list[dict] | None = None,
    targets: list[str] | tuple[str, ...] = DEFAULT_TARGETS,
    allow_ping_fallback: bool = True,
) -> InternetCheckResult:
    """Comprueba salida real a Internet reusando una conexión API RouterOS ya abierta."""
    try:
        netwatch_rows = list(api("/tool/netwatch/print"))
    except Exception as exc:
        logger.debug("Internet check: no se pudo leer /tool/netwatch: %s", exc)
        netwatch_rows = []

    nw_result = evaluate_netwatch_rows(netwatch_rows, wan_links=wan_links)
    if nw_result is not None:
        return nw_result

    if not allow_ping_fallback:
        return InternetCheckResult(checked=False, internet_ok=None)

    return check_internet_via_ping(api, targets=targets)
