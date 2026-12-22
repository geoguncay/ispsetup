"""Motor de alertas de conectividad e Internet con correlación topológica y anti-ruido.

Evalúa transiciones de estado (`online`, `degraded`, `no_internet`, `offline`, `tunnel_down`),
calcula el impacto consolidado (routers hijos y clientes activos), suprime alertas de hijos
cuando el equipo aguas arriba ya está caído y encola el envío asíncrono por los canales
habilitados (Telegram, correo, webhook). Cada incidencia queda además en el historial
(`AlertEvent`), se notifique o no.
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
from app.models.alert import SEVERITY_CRITICAL, SEVERITY_WARNING
from app.models.system_settings import SystemSettings
from app.services.alerts import events as alert_events
from app.services.notifications.channels import enabled_channels
from app.services.notifications.preferences import resolve_connectivity_policy
from app.services.notifications.telegram import escape_html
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


_ENTITY_TYPE = {"router": "Router", "load_balancer": "LoadBalancer"}

_STATUS_TITLES = {
    "offline": "Fuera de línea",
    "tunnel_down": "Sin conexión (túnel caído)",
    "no_internet": "Sin salida a Internet",
    "degraded": "Degradado (WAN caída)",
    "failover": "Operando por WAN de respaldo",
}


def _wan_label(link: dict) -> str:
    iface = str(link.get("interface") or "WAN")
    name = (link.get("name") or "").strip()
    return f"{iface} ({name})" if name else iface


def failover_info(kind: str, device, status: str, wans_down: list[str]) -> dict[str, Any] | None:
    """Si un balanceador en modo failover perdió su WAN principal, devuelve qué WAN la reemplaza.

    La principal es la de menor `priority` (igual que el script de failover). Solo aplica con el
    equipo `degraded`: si todas las WAN cayeron el estado ya es `no_internet`.
    """
    if kind != "load_balancer" or status != "degraded" or getattr(device, "algorithm", None) != "failover":
        return None
    links = [link for link in (getattr(device, "wan_links", None) or []) if isinstance(link, dict)]
    if len(links) < 2:
        return None
    ordered = sorted(links, key=lambda link: link.get("priority") or 0)
    primary = _wan_label(ordered[0])
    if primary not in wans_down:
        return None
    backups = [_wan_label(link) for link in ordered[1:] if _wan_label(link) not in wans_down]
    return {"primary": primary, "active_backup": backups[0] if backups else None}


def _connectivity_alert_type(kind: str, status: str) -> str:
    if status == "no_internet":
        return "no_internet"
    if status == "failover":
        return "wan_failover"
    if status == "degraded":
        return "wan_degraded"
    return "lb_down" if kind == "load_balancer" else "router_down"


def _record_problem_event(db, kind: str, device, status: str, now: datetime, *,
                          detail: str | None, wans_down: list[str], suppressed_by: str | None = None,
                          notified: bool = False, message: str | None = None) -> None:
    failover = failover_info(kind, device, status, wans_down)
    if failover:
        status = "failover"
    details: dict[str, Any] = {"status": status}
    if failover:
        details["failover"] = failover
    if detail:
        details["detail"] = detail[:500]
    if wans_down:
        details["wans_down"] = wans_down
    if suppressed_by:
        details["suppressed_by"] = suppressed_by
    alert_events.safe(
        alert_events.open_or_update, db,
        dedup_key=f"connectivity:{kind}:{device.id}",
        alert_type=_connectivity_alert_type(kind, status),
        severity=SEVERITY_WARNING if status in ("degraded", "failover") else SEVERITY_CRITICAL,
        entity_type=_ENTITY_TYPE.get(kind, kind),
        entity_id=device.id,
        entity_name=device.name,
        title=f"{_STATUS_TITLES.get(status, status)}: {device.name}",
        now=now,
        message=message,
        details=details,
        notified=notified,
        status_label=_STATUS_TITLES.get(status, status),
    )


def _resolve_dispatch_policy(
    cfg: SystemSettings,
    kind: str,
    device,
    status: str,
    *,
    is_recovery: bool,
    incident_channels: list[str] | None = None,
) -> tuple[bool, list[str]]:
    """Devuelve (debe_enviar_externo, canales_externos_listos) según la matriz global o la personalización del equipo."""
    policy = resolve_connectivity_policy(cfg, kind=kind, device=device, status=status)
    if is_recovery:
        if not policy["notify_recovery"]:
            return False, []
        wanted = incident_channels if incident_channels is not None else policy["external_channels"]
    else:
        if not policy["enabled"]:
            return False, []
        wanted = policy["external_channels"]
    ready = enabled_channels(cfg, wanted)
    return bool(ready), ready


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
    failover: dict[str, Any] | None = None,
) -> str:
    """Construye el mensaje HTML de Telegram para un evento de conectividad o recuperación.

    Con `failover` (balanceador en modo failover sin su WAN principal) el aviso dice qué WAN
    de respaldo quedó en uso; en la recuperación, que volvió la principal.
    """
    name = escape_html(device.name)
    lan_ip = effective_lan_ip(device)
    access_type = effective_access_type(device)
    access_tag = _ACCESS_LABEL.get(access_type or "", "")
    ip_line = (
        f"<code>{escape_html(lan_ip)}</code>"
        f"{f' · {escape_html(access_tag)}' if access_tag else ''}"
        if lan_ip and lan_ip != device.ip
        else f"<code>{escape_html(device.ip)}</code>{f' · {escape_html(access_tag)}' if access_tag else ''}"
    )

    lines: list[str] = []
    if is_recovery:
        lines.append("<b>🟢 WAN principal restablecida</b>" if failover else "<b>🟢 Equipo recuperado</b>")
        lines.append(f"<b>Equipo:</b> {name}")
        lines.append(f"<b>IP:</b> {ip_line}")        
        if getattr(device, "site_name", None):
            lines.append(f"<b>Sitio:</b> {escape_html(device.site_name)}")
        lines.append("<b>Estado:</b> En línea")
        if duration_seconds is not None:
            lines.append(f"<b>Duración del corte:</b> {escape_html(_format_duration(duration_seconds))}")
    else:
        if failover:
            lines.append("<b>🟠 Operando por WAN de respaldo</b>")
        elif new_status == "degraded":
            lines.append("<b>🟠 Degradado (WAN caída)</b>")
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

        if failover:
            lines.append(f"<b>WAN principal caída:</b> {escape_html(failover['primary'])}")
            if failover.get("active_backup"):
                lines.append(f"<b>En uso:</b> {escape_html(failover['active_backup'])}")
        elif wans_down:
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
    connectivity_key = f"connectivity:{kind}:{device.id}"

    # Historial: la recuperación cierra la incidencia abierta aunque el equipo esté silenciado.
    if new_status == "online":
        open_event = alert_events.safe(alert_events.find_open, db, connectivity_key)
        was_failover = bool(open_event and (open_event.details or {}).get("status") == "failover")
        alert_events.safe(alert_events.resolve, db, connectivity_key, now,
                          "WAN principal restablecida" if was_failover else "En línea")

    if not getattr(device, "alert_notifications", True):
        if new_status in PROBLEM_STATUSES and old_status is not None:
            _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down)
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
        prev_problem_status = str(incident.get("notified_status") or incident.get("status") or "offline")
        can_send_rec, rec_channels = _resolve_dispatch_policy(
            cfg,
            kind,
            device,
            prev_problem_status,
            is_recovery=True,
            incident_channels=incident.get("channels"),
        )
        if not can_send_rec:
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
            failover=incident.get("failover"),
        )
        _enqueue_alert(
            dispatch_fn=dispatch_fn,
            kind=kind,
            device_id=str(device.id),
            device_name=device.name,
            event_type="recovery",
            html_text=html_text,
            subject=f"Recuperado: {device.name}",
            channels=rec_channels,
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
        _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down)
        return {"sent": False, "reason": "duplicate_incident"}

    # Cooldown antirebote para cambios menores repetidos
    if incident and incident.get("last_notified_at") and new_status == "degraded":
        try:
            last_dt = datetime.fromisoformat(incident["last_notified_at"])
            if (now - last_dt).total_seconds() < FLAP_COOLDOWN_SECONDS and prev_wans == wans_down:
                _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down)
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
            _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down,
                                  suppressed_by=parent_name)
            return {"sent": False, "reason": "suppressed_by_upstream", "upstream": parent_name}

    can_send, target_channels = _resolve_dispatch_policy(
        cfg, kind, device, new_status, is_recovery=False
    )
    if not can_send:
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
        _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down)
        return {"sent": False, "reason": "event_disabled"}

    impact = _compute_impact(db, kind, device)
    failover = failover_info(kind, device, new_status, wans_down)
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
        failover=failover,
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
            "channels": target_channels,
            "wans_down": wans_down,
            "failover": failover,
        }),
    )

    _record_problem_event(db, kind, device, new_status, now, detail=detail, wans_down=wans_down,
                          notified=True, message=html_text)
    _enqueue_alert(
        dispatch_fn=dispatch_fn,
        kind=kind,
        device_id=str(device.id),
        device_name=device.name,
        event_type="wan_failover" if failover else new_status,
        html_text=html_text,
        subject=f"{_STATUS_TITLES.get('failover' if failover else new_status, new_status)}: {device.name}",
        channels=target_channels,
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
    subject: str | None = None,
    channels: list[str] | None = None,
) -> None:
    if dispatch_fn is not None:
        dispatch_fn(
            kind=kind,
            device_id=device_id,
            device_name=device_name,
            event_type=event_type,
            html_text=html_text,
            channels=channels,
        )
        return
    try:
        from app.workers.notifications import send_alert

        send_alert.delay(
            kind=kind,
            device_id=device_id,
            device_name=device_name,
            event_type=event_type,
            html_text=html_text,
            subject=subject,
            channels=channels,
        )
    except Exception as exc:
        logger.warning("No se pudo encolar la alerta para %s: %s", device_name, exc)
