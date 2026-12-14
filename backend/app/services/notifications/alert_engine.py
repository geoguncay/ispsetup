"""Motor de alertas de conectividad e Internet con correlación topológica y anti-ruido.

Evalúa transiciones de estado (`online`, `degraded`, `no_internet`, `offline`, `tunnel_down`),
calcula el impacto consolidado (routers hijos y clientes activos), suprime alertas de hijos
cuando el equipo aguas arriba ya está caído y encola el envío asíncrono a Telegram.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from app.core.redis import GATEWAY_HEALTH_PREFIX, LB_HEALTH_PREFIX
from app.models.load_balancer import LoadBalancer
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.services.notifications.telegram import escape_html
from app.services.router.internet_check import resolve_device_alert_config
from app.services.router.network_fingerprint import effective_access_type, effective_lan_ip
from app.services.router.uplinks import MAX_CHAIN, client_counts, get_downstream, get_upstream

logger = logging.getLogger(__name__)

ALERT_INCIDENT_PREFIX = "alert:incident:"
ALERT_INCIDENT_TTL = 7 * 24 * 3600  # 7 días
FLAP_COOLDOWN_SECONDS = 300  # 5 min para re-alertas de igual severidad
DOWN_STATUSES = frozenset({"offline", "tunnel_down", "no_internet"})
PROBLEM_STATUSES = frozenset({"offline", "tunnel_down", "no_internet", "degraded"})

_ACCESS_LABEL = {
    "zerotier": "ZeroTier",
    "wireguard": "WireGuard",
    "vpn": "VPN",
    "direct": "Directa",
}


def _format_duration(seconds: int) -> str:
    seconds = max(0, int(seconds))
    days, rem = divmod(seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, secs = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days}d")
    if hours:
        parts.append(f"{hours}h")
    if minutes:
        parts.append(f"{minutes}m")
    if secs or not parts:
        parts.append(f"{secs}s")
    return " ".join(parts)


def _format_local_time(now: datetime, tz_name: str | None) -> str:
    try:
        tz = ZoneInfo(tz_name or "UTC")
        local_dt = now.astimezone(tz)
    except Exception:
        local_dt = now
    return local_dt.strftime("%d/%m/%Y %H:%M")


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def _compute_impact(db, kind: str, device) -> dict[str, int]:
    """Calcula el impacto consolidado: clientes propios + routers aguas abajo y sus clientes."""
    own_static = 0
    own_pppoe = 0
    if kind == "router":
        counts = client_counts(db, device)
        own_static = counts.get("static", 0)
        own_pppoe = counts.get("pppoe", 0)

    visited: set = {device.id}
    queue = list(get_downstream(db, device))
    downstream_routers = 0
    downstream_clients = 0

    while queue:
        child = queue.pop(0)
        if child.id in visited:
            continue
        visited.add(child.id)
        downstream_routers += 1
        c_counts = client_counts(db, child)
        downstream_clients += sum(c_counts.values())
        queue.extend(get_downstream(db, child))

    own_total = own_static + own_pppoe
    return {
        "own_static": own_static,
        "own_pppoe": own_pppoe,
        "own_total": own_total,
        "downstream_routers": downstream_routers,
        "downstream_clients": downstream_clients,
        "total_clients": own_total + downstream_clients,
    }


async def _ancestor_is_down(db, router: Router, cache) -> tuple[bool, str | None]:
    """True si algún equipo aguas arriba en la cadena `uplink_id` está caído o sin Internet."""
    current = router
    seen: set = {router.id}
    for _ in range(MAX_CHAIN):
        upstream = get_upstream(db, current)
        if upstream is None or upstream.id in seen:
            return False, None
        seen.add(upstream.id)
        is_lb = isinstance(upstream, LoadBalancer)
        prefix = LB_HEALTH_PREFIX if is_lb else GATEWAY_HEALTH_PREFIX
        raw = await cache.get(f"{prefix}{upstream.id}")
        if raw:
            try:
                data = json.loads(raw)
                if data.get("status") in DOWN_STATUSES:
                    return True, upstream.name
            except Exception:
                pass
        if is_lb:
            return False, None
        current = upstream
    return False, None


def _event_enabled(cfg: SystemSettings, kind: str, device, new_status: str, is_recovery: bool) -> bool:
    if not cfg.tg_enabled or not cfg.tg_bot_token_encrypted or not (cfg.tg_chat_id or "").strip():
        return False
    dev_cfg = resolve_device_alert_config(device, kind=kind, global_cfg=cfg)
    if is_recovery:
        return bool(dev_cfg["notify_recovery"])
    if new_status == "degraded":
        return bool(dev_cfg["notify_wan_degraded"])
    if new_status == "no_internet":
        return bool(dev_cfg["notify_no_internet"])
    if new_status in ("offline", "tunnel_down"):
        return bool(dev_cfg["notify_down"])
    return False


def format_alert_message(
    *,
    kind: str,
    device,
    new_status: str,
    is_recovery: bool,
    now: datetime,
    tz_name: str | None = None,
    wans_down: list[str] | None = None,
    detail: str | None = None,
    duration_seconds: int | None = None,
    impact: dict[str, int] | None = None,
) -> str:
    """Construye el mensaje HTML de Telegram para un evento de conectividad o recuperación."""
    name = escape_html(device.name)
    lan_ip = effective_lan_ip(device)
    access_type = effective_access_type(device)
    access_tag = _ACCESS_LABEL.get(access_type or "", "")
    ip_line = (
        f"<code>{escape_html(lan_ip)}</code>"
        f"{f' · {escape_html(access_tag)}' if access_tag else ''})"
        if lan_ip and lan_ip != device.ip
        else f"<code>{escape_html(device.ip)}</code>{f' · {escape_html(access_tag)}' if access_tag else ''}"
    )

    lines: list[str] = []
    if is_recovery:
        lines.append(f"<b>🟢 Equipo recuperado</b>")
        lines.append(f"<b>Equipo:</b> {name}")
        lines.append(f"<b>IP:</b> {ip_line}")        
        if getattr(device, "site_name", None):
            lines.append(f"<b>Sitio:</b> {escape_html(device.site_name)}")
        lines.append("<b>Estado:</b> En línea")
        if duration_seconds is not None:
            lines.append(f"<b>Duración del corte:</b> {escape_html(_format_duration(duration_seconds))}")
    else:
        if new_status == "degraded":
            lines.append(f"<b>🟠 Degradado (WAN caída)</b>")
        elif new_status == "no_internet":
            lines.append(f"<b>🔴 Sin salida a Internet</b>")
        elif new_status == "tunnel_down":
            lines.append(f"<b>🔴 Sin conexión (túnel caído)</b>")
        else:
            lines.append(f"<b>🔴 Fuera de línea</b>")

        lines.append(f"<b>Equipo:</b> {name}")
        lines.append(f"<b>IP:</b> {ip_line}")
        if getattr(device, "site_name", None):
            lines.append(f"<b>Sitio:</b> {escape_html(device.site_name)}")

        if wans_down:
            lines.append(f"<b>WAN afectada:</b> {escape_html(', '.join(wans_down))}")
        if detail:
            lines.append(f"<b>Detalle:</b> {escape_html(detail[:260])}")

        if impact and (impact["total_clients"] > 0 or impact["downstream_routers"] > 0):
            impact_parts: list[str] = []
            if impact["downstream_routers"] > 0:
                impact_parts.append(_plural(impact["downstream_routers"], "router aguas abajo", "routers aguas abajo"))
            if impact["total_clients"] > 0:
                client_text = _plural(impact["total_clients"], "cliente activo", "clientes activos")
                if kind == "router" and impact["downstream_routers"] == 0:
                    client_text += f" ({impact['own_static']} estáticos · {impact['own_pppoe']} PPPoE)"
                impact_parts.append(client_text)
            lines.append(f"<b>Impacto:</b> {escape_html(' · '.join(impact_parts))}")

    lines.append(f"<b>Hora:</b> {escape_html(_format_local_time(now, tz_name))}")
    return "\n".join(lines)


async def evaluate_device_alert(
    *,
    db,
    kind: str,
    device,
    old_status: str | None,
    new_status: str,
    now: datetime,
    cache,
    wans_down: list[str] | None = None,
    detail: str | None = None,
    dispatch_fn=None,
) -> dict[str, Any]:
    """Evalúa si un cambio de estado debe disparar una alerta Telegram y la encola.

    Devuelve un dict de diagnóstico (`{"sent": bool, "reason": str, "message"?: str}`) útil
    para pruebas y trazabilidad.
    """
    wans_down = sorted(wans_down or [])
    if not getattr(device, "alert_notifications", True):
        return {"sent": False, "reason": "device_muted"}

    cfg = db.query(SystemSettings).first()
    if cfg is None:
        return {"sent": False, "reason": "no_settings"}

    incident_key = f"{ALERT_INCIDENT_PREFIX}{kind}:{device.id}"
    raw_incident = await cache.get(incident_key)
    incident: dict[str, Any] | None = None
    if raw_incident:
        try:
            incident = json.loads(raw_incident)
        except Exception:
            incident = None

    # ── Caso 1: Recuperación hacia `online` ──────────────────────────────────
    if new_status == "online":
        if not incident:
            return {"sent": False, "reason": "already_healthy"}

        await cache.delete(incident_key)
        # Solo notificar recuperación si previamente enviamos alerta de caída/degradación
        if not incident.get("notified"):
            return {"sent": False, "reason": "incident_was_suppressed"}
        if not _event_enabled(cfg, kind, device, new_status, is_recovery=True):
            return {"sent": False, "reason": "recovery_disabled"}

        duration_seconds: int | None = None
        if incident.get("started_at"):
            try:
                started = datetime.fromisoformat(incident["started_at"])
                duration_seconds = max(0, int((now - started).total_seconds()))
            except ValueError:
                duration_seconds = None

        html_text = format_alert_message(
            kind=kind,
            device=device,
            new_status=new_status,
            is_recovery=True,
            now=now,
            tz_name=cfg.loc_timezone,
            duration_seconds=duration_seconds,
        )
        _enqueue_alert(
            dispatch_fn=dispatch_fn,
            kind=kind,
            device_id=str(device.id),
            device_name=device.name,
            event_type="recovery",
            html_text=html_text,
        )
        return {"sent": True, "reason": "recovery", "message": html_text}

    # ── Caso 2: Estado problemático (`offline`, `tunnel_down`, `no_internet`, `degraded`) ──
    if new_status not in PROBLEM_STATUSES:
        return {"sent": False, "reason": "ignored_status"}

    # Sin estado previo conocido (primer sondeo tras reinicio): registrar incidente solo si venía de online,
    # o esperar a que ya hubiera estado observado para evitar falsas alertas al arrancar el servidor.
    if old_status is None and incident is None:
        return {"sent": False, "reason": "initial_poll"}

    # Decidir si es una transición nueva o escalada relevante
    prev_notified = (incident or {}).get("notified_status")
    prev_wans = sorted((incident or {}).get("wans_down") or [])
    same_incident = (
        incident is not None
        and prev_notified == new_status
        and (new_status != "degraded" or prev_wans == wans_down)
    )
    # Tratar offline ↔ tunnel_down como el mismo corte (sin spam al cambiar diagnóstico ZeroTier)
    if (
        incident is not None
        and prev_notified in ("offline", "tunnel_down")
        and new_status in ("offline", "tunnel_down")
    ):
        same_incident = True

    if same_incident:
        return {"sent": False, "reason": "duplicate_incident"}

    # Cooldown antirebote para cambios menores repetidos
    if incident and incident.get("last_notified_at") and new_status == "degraded":
        try:
            last_dt = datetime.fromisoformat(incident["last_notified_at"])
            if (now - last_dt).total_seconds() < FLAP_COOLDOWN_SECONDS and prev_wans == wans_down:
                return {"sent": False, "reason": "cooldown"}
        except ValueError:
            pass

    started_at = (incident or {}).get("started_at") or now.isoformat()

    # Correlación topológica: si es router y su padre ya está caído/sin Internet, suprimir alerta
    if kind == "router" and new_status in DOWN_STATUSES:
        parent_down, parent_name = await _ancestor_is_down(db, device, cache)
        if parent_down:
            await cache.setex(
                incident_key,
                ALERT_INCIDENT_TTL,
                json.dumps({
                    "status": new_status,
                    "started_at": started_at,
                    "notified": False,
                    "suppressed_by": parent_name,
                    "wans_down": wans_down,
                }),
            )
            return {"sent": False, "reason": "suppressed_by_upstream", "upstream": parent_name}

    if not _event_enabled(cfg, kind, device, new_status, is_recovery=False):
        await cache.setex(
            incident_key,
            ALERT_INCIDENT_TTL,
            json.dumps({
                "status": new_status,
                "started_at": started_at,
                "notified": False,
                "wans_down": wans_down,
            }),
        )
        return {"sent": False, "reason": "event_disabled"}

    impact = _compute_impact(db, kind, device)
    html_text = format_alert_message(
        kind=kind,
        device=device,
        new_status=new_status,
        is_recovery=False,
        now=now,
        tz_name=cfg.loc_timezone,
        wans_down=wans_down,
        detail=detail,
        impact=impact,
    )

    await cache.setex(
        incident_key,
        ALERT_INCIDENT_TTL,
        json.dumps({
            "status": new_status,
            "notified_status": new_status,
            "started_at": started_at,
            "last_notified_at": now.isoformat(),
            "notified": True,
            "wans_down": wans_down,
        }),
    )

    _enqueue_alert(
        dispatch_fn=dispatch_fn,
        kind=kind,
        device_id=str(device.id),
        device_name=device.name,
        event_type=new_status,
        html_text=html_text,
    )
    return {"sent": True, "reason": new_status, "message": html_text}


def _enqueue_alert(
    *,
    dispatch_fn,
    kind: str,
    device_id: str,
    device_name: str,
    event_type: str,
    html_text: str,
) -> None:
    if dispatch_fn is not None:
        dispatch_fn(
            kind=kind,
            device_id=device_id,
            device_name=device_name,
            event_type=event_type,
            html_text=html_text,
        )
        return
    try:
        from app.workers.notifications import send_telegram_alert

        send_telegram_alert.delay(
            kind=kind,
            device_id=device_id,
            device_name=device_name,
            event_type=event_type,
            html_text=html_text,
        )
    except Exception as exc:
        logger.warning("No se pudo encolar alerta Telegram para %s: %s", device_name, exc)
