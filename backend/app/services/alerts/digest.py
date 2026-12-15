"""Resumen periódico de alertas (diario o semanal) por los canales elegidos.

Incluye: alertas nuevas del período por tipo, equipos más afectados (tiempo con alertas de
conectividad), alertas que siguen activas, pendientes de revisión y estado de los respaldos.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.alert import (
    BACKUP_KIND_ROUTER,
    BACKUP_KIND_SYSTEM,
    REVIEW_DONE,
    AlertEvent,
    BackupRun,
)
from app.models.system_settings import SystemSettings
from app.services.notifications.telegram import escape_html

ALERT_TYPE_LABELS = {
    "router_down": "Router caído",
    "lb_down": "Balanceador caído",
    "no_internet": "Sin Internet",
    "wan_degraded": "WAN caída",
    "wan_failover": "Por WAN de respaldo",
    "client_high_usage": "Consumo alto de cliente",
    "link_saturation": "Enlace saturado",
    "ap_down": "AP caído",
    "ap_low_signal": "Señal baja en AP",
    "ap_low_ccq": "CCQ bajo en AP",
    "ap_stations_drop": "Caída de estaciones",
    "device_cpu": "CPU alta",
    "device_memory": "Memoria alta",
    "device_temperature": "Temperatura alta",
    "device_disk": "Disco casi lleno",
    "backup_system": "Respaldo del sistema",
    "backup_router": "Respaldo de router",
}
_CONNECTIVITY = {"router_down", "lb_down", "no_internet", "ap_down"}


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _local(now: datetime, tz_name: str | None) -> datetime:
    try:
        return now.astimezone(ZoneInfo(tz_name or "UTC"))
    except Exception:
        return now


def _fmt_duration(seconds: float) -> str:
    seconds = int(max(0, seconds))
    h, rem = divmod(seconds, 3600)
    m = rem // 60
    return f"{h}h {m}m" if h else f"{m}m"


def period_for(cfg: SystemSettings) -> timedelta:
    return timedelta(days=7 if cfg.digest_frequency == "weekly" else 1)


def is_due(cfg: SystemSettings, now: datetime) -> bool:
    if not cfg.digest_enabled:
        return False
    local_now = _local(now, cfg.loc_timezone)
    if local_now.hour != cfg.digest_hour:
        return False
    if cfg.digest_frequency == "weekly" and local_now.weekday() != cfg.digest_weekday:
        return False
    if cfg.digest_last_sent_at is None:
        return True
    # Margen de 1 h para no repetir dentro de la misma hora ni saltarse un período por desfase.
    return now - _aware(cfg.digest_last_sent_at) >= period_for(cfg) - timedelta(hours=1)


def build_digest(db: Session, since: datetime, until: datetime, *, tz_name: str | None = None,
                 company: str = "ISPSETUP", period_label: str = "Resumen diario") -> str:
    events = (
        db.query(AlertEvent)
        .filter(AlertEvent.started_at < until,
                (AlertEvent.resolved_at.is_(None)) | (AlertEvent.resolved_at >= since))
        .all()
    )
    new_events = [e for e in events if _aware(e.started_at) >= since]
    by_type = Counter(e.alert_type for e in new_events)

    downtime: dict[str, float] = defaultdict(float)
    for e in events:
        if e.alert_type not in _CONNECTIVITY:
            continue
        start = max(_aware(e.started_at), since)
        end = min(_aware(e.resolved_at), until) if e.resolved_at else until
        downtime[e.entity_name] += max(0.0, (end - start).total_seconds())
    worst = sorted(downtime.items(), key=lambda kv: kv[1], reverse=True)[:5]

    active = [e for e in events if e.resolved_at is None]
    pending_review = db.query(AlertEvent).filter(
        AlertEvent.started_at >= since, AlertEvent.review_status != REVIEW_DONE).count()

    local_since = _local(since, tz_name).strftime("%d/%m %H:%M")
    local_until = _local(until, tz_name).strftime("%d/%m %H:%M")
    lines = [f"<b>📋 {escape_html(period_label)} de alertas — {escape_html(company)}</b>",
             f"{local_since} → {local_until}", ""]
    if not new_events:
        lines.append("✅ Sin alertas nuevas en el período.")
    else:
        lines.append(f"<b>Alertas nuevas:</b> {len(new_events)}")
        for alert_type, count in by_type.most_common():
            lines.append(f"• {escape_html(ALERT_TYPE_LABELS.get(alert_type, alert_type))}: {count}")
    if worst:
        lines += ["", "<b>Más tiempo con fallas de conexión:</b>"]
        lines += [f"• {escape_html(name)} — {_fmt_duration(sec)}" for name, sec in worst]
    lines += ["", f"<b>Activas ahora:</b> {len(active)}"]
    lines += [f"• {escape_html(e.title)}" for e in sorted(active, key=lambda e: e.started_at)[:10]]
    if pending_review:
        lines.append(f"<b>Pendientes de revisión:</b> {pending_review}")

    backup_lines = []
    for kind, label in ((BACKUP_KIND_SYSTEM, "Base de datos"), (BACKUP_KIND_ROUTER, "Routers")):
        runs = db.query(BackupRun).filter(BackupRun.kind == kind, BackupRun.created_at >= since).all()
        if not runs:
            continue
        ok = sum(1 for r in runs if r.status == "ok")
        failed = [r.target_name for r in runs if r.status != "ok"]
        changed = [r.target_name for r in runs if r.changed]
        text = f"• {label}: {ok} correctos"
        if failed:
            text += f", {len(failed)} fallidos ({escape_html(', '.join(sorted(set(failed))))})"
        if changed:
            text += f" · configuración cambiada en {escape_html(', '.join(sorted(set(changed))))}"
        backup_lines.append(text)
    if backup_lines:
        lines += ["", "<b>Respaldos:</b>", *backup_lines]
    return "\n".join(lines)


def send_digest(db: Session, now: datetime, notify=None, *, force: bool = False) -> bool:
    """Envía el resumen si toca (o siempre con `force`). Devuelve True si se encoló."""
    cfg = db.query(SystemSettings).first()
    if cfg is None or (not force and not is_due(cfg, now)):
        return False
    channels = [c for c in (cfg.digest_channels or []) if c]
    if not channels:
        return False
    from app.models.company import Company

    company = db.query(Company).first()
    label = "Resumen semanal" if cfg.digest_frequency == "weekly" else "Resumen diario"
    html_text = build_digest(db, now - period_for(cfg), now, tz_name=cfg.loc_timezone,
                             company=company.name if company else "ISPSETUP", period_label=label)
    if notify is None:
        from app.workers.notifications import send_alert

        notify = send_alert.delay
    notify(kind="digest", device_id="digest", device_name=label, event_type="digest",
           html_text=html_text, channels=channels, subject=f"{label} de alertas")
    if not force:
        cfg.digest_last_sent_at = now
        db.commit()
    return True
