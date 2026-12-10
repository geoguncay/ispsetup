"""
Salud de clientes: alertas y puntaje diario (docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 4).

  - `compute_alerts`: alertas de un cliente con ventanas fijas (30 días para disponibilidad y
    calidad, 7 días para saturación, 24 h frente a la semana anterior para la señal).
  - `record_daily`: guarda en `client_health_daily` el puntaje de 30 días y las alertas de cada
    cliente para el día local de hoy (tarea diaria; idempotente: recalcula el día).
"""
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_status import ClientStatus
from app.models.client_status_history import HEALTH_RETENTION_DAYS, ClientHealthDaily
from app.models.equipment_snmp import EquipmentSnmpSample
from app.models.plan import Plan
from app.models.traffic_rollup import RES_1H, TrafficClientRollup
from app.schemas.client_health import ClientHealthConfig
from app.services import client_stats as cs
from app.services.plan_assignment import current_plan_of
from app.services.router.stats import _local_timezone
from app.services.traffic_rollups import aware

logger = logging.getLogger(__name__)

SEVERITY_ORDER = {"critical": 0, "warning": 1}


def _alert(code: str, severity: str, message: str) -> dict:
    return {"code": code, "severity": severity, "message": message}


def _fmt(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def signal_drops(db: Session, client_id: uuid.UUID, now: datetime) -> list[tuple[str, float, float | None]]:
    """(ip, media de las últimas 24 h, media de los 7 días anteriores o None) por equipo con datos recientes."""
    s = EquipmentSnmpSample
    day_ago, week_before = now - timedelta(days=1), now - timedelta(days=8)

    def means(a, b):
        rows = db.execute(select(s.ip, func.avg(s.signal_dbm)).where(
            s.client_id == client_id, s.timestamp >= a, s.timestamp < b, s.signal_dbm.isnot(None),
        ).group_by(s.ip)).all()
        return {ip: float(v) for ip, v in rows if v is not None}

    recent, before = means(day_ago, now), means(week_before, day_ago)
    return [(ip, recent[ip], before.get(ip)) for ip in sorted(recent)]


def saturated_hours_week(db: Session, client_id: uuid.UUID, plan: Plan | None, now: datetime, pct: int) -> int | None:
    plan_bps = cs.plan_down_bps(plan)
    if not plan_bps:
        return None
    tr = TrafficClientRollup
    return db.scalar(select(func.count()).where(
        tr.client_id == client_id, tr.resolution == RES_1H, tr.bucket >= now - timedelta(days=7),
        tr.rx_rate_max >= pct / 100 * plan_bps,
    )) or 0


def compute_alerts(db: Session, client: Client, now: datetime, cfg: ClientHealthConfig,
                   availability: dict | None = None, quality: dict | None = None,
                   plan: Plan | None = None) -> list[dict]:
    """
    Alertas activas del cliente, de más grave a menos. `availability` y `quality` deben ser las de
    los últimos 30 días (se calculan si no se pasan); un cliente suspendido no genera alertas de red.
    """
    alerts: list[dict] = []
    if availability is None or quality is None:
        availability, quality = cs.presence_stats(db, client.id, cs.Period(now - timedelta(days=30), now), now)

    if client.active:
        ongoing = availability["outages"]["ongoing"]
        if ongoing and ongoing["duration_seconds"] >= cfg.alert_outage_minutes * 60:
            hours = ongoing["duration_seconds"] / 3600
            since = f"{_fmt(hours, 1)} h" if hours < 48 else f"{int(hours // 24)} días"
            alerts.append(_alert("outage", "critical", f"Fuera de línea desde hace {since}"))

        avail = availability["availability_pct"]
        if avail is not None and avail < cfg.alert_availability_pct:
            severity = "critical" if avail < cfg.availability_bad_pct else "warning"
            alerts.append(_alert("low_availability", severity,
                                 f"Disponibilidad de {_fmt(avail, 2)} % en 30 días "
                                 f"(mínimo {_fmt(cfg.alert_availability_pct, 1)} %)"))

        p95 = quality["latency_p95_ms"]
        if p95 is not None and p95 > cfg.alert_latency_p95_ms:
            alerts.append(_alert("high_latency", "warning",
                                 f"Latencia p95 de {p95:.0f} ms en 30 días (máximo {cfg.alert_latency_p95_ms:.0f} ms)"))

        loss = quality["packet_loss_avg_pct"]
        if loss is not None and loss > cfg.alert_packet_loss_pct:
            alerts.append(_alert("packet_loss", "warning", f"Pérdida de paquetes media de {_fmt(loss)} % en 30 días"))

        for ip, recent, before in signal_drops(db, client.id, now):
            if before is not None and before - recent >= cfg.alert_signal_drop_db:
                alerts.append(_alert("signal_drop", "warning",
                                     f"La señal de {ip} bajó {before - recent:.0f} dB: {recent:.0f} dBm en las "
                                     f"últimas 24 h frente a {before:.0f} dBm la semana anterior"))
            elif recent < cfg.weak_signal_dbm:
                alerts.append(_alert("weak_signal", "warning",
                                     f"Señal débil en {ip}: {recent:.0f} dBm en las últimas 24 h"))

        status = db.get(ClientStatus, client.id)
        if status is not None and status.mac_mismatch:
            alerts.append(_alert("mac_mismatch", "warning",
                                 f"La MAC vista en el router ({status.mac_detected}) no es la registrada"))

        plan = plan if plan is not None else current_plan_of(db, client)
        hours = saturated_hours_week(db, client.id, plan, now, cfg.saturation_pct)
        if hours is not None and hours >= cfg.alert_saturated_hours_week:
            alerts.append(_alert("plan_saturation", "warning",
                                 f"{hours} h en 7 días con el plan al {cfg.saturation_pct} % o más: "
                                 f"valorar un plan mayor"))

    return sorted(alerts, key=lambda a: SEVERITY_ORDER[a["severity"]])


def record_daily(db: Session, now: datetime | None = None, client_ids: list[uuid.UUID] | None = None) -> int:
    """Puntaje de 30 días y alertas de cada cliente para el día local de `now`. Devuelve filas escritas."""
    now = now or datetime.now(timezone.utc)
    cfg = cs.load_health_config(db)
    tz = _local_timezone(db)
    day = now.astimezone(tz).date()
    period = cs.Period(now - timedelta(days=30), now)

    query = db.query(Client)
    if client_ids is not None:
        query = query.filter(Client.id.in_(client_ids))
    written = 0
    for client in query.all():
        try:
            stats = cs.client_stats(db, client, period, now, cfg, tz)
            plan = current_plan_of(db, client)
            alerts = compute_alerts(db, client, now, cfg, stats["availability"], stats["quality"], plan)
        except Exception as exc:  # un cliente con datos raros no frena al resto
            logger.warning("Salud diaria: no se pudo calcular el cliente %s: %s", client.id, exc)
            db.rollback()
            continue
        health = stats["health"]
        row = db.get(ClientHealthDaily, (client.id, day))
        if row is None:
            row = ClientHealthDaily(client_id=client.id, day=day)
            db.add(row)
        row.score = health["score"]
        row.level = health["level"]
        row.components = health["components"]
        row.alerts = alerts
        row.alert_count = len(alerts)
        row.computed_at = now
        written += 1
        if written % 200 == 0:
            db.commit()
    db.commit()
    return written


def full_client_stats(db: Session, client: Client, period: cs.Period, now: datetime) -> dict:
    """Lo que devuelve GET /clients/{id}/stats: estadísticas, alertas e historial diario del puntaje."""
    cfg = cs.load_health_config(db)
    out = cs.client_stats(db, client, period, now, cfg)
    # Alertas con ventanas fijas (no dependen del periodo elegido): reutiliza el cálculo si ya son 30 días.
    thirty = ((out["availability"], out["quality"]) if period.duration == timedelta(days=30) and period.end == now
              else (None, None))
    out["alerts"] = compute_alerts(db, client, now, cfg, *thirty)
    out["health_history"] = health_history(db, client.id, period.start, period.end)
    return out


def purge_old(db: Session, now: datetime) -> int:
    cutoff = (now - timedelta(days=HEALTH_RETENTION_DAYS)).date()
    deleted = db.execute(delete(ClientHealthDaily).where(ClientHealthDaily.day < cutoff),
                         execution_options={"synchronize_session": False}).rowcount
    db.commit()
    return deleted or 0


def health_history(db: Session, client_id: uuid.UUID, start: datetime, end: datetime) -> list[dict]:
    rows = db.execute(select(ClientHealthDaily.day, ClientHealthDaily.score, ClientHealthDaily.level,
                             ClientHealthDaily.alert_count)
                      .where(ClientHealthDaily.client_id == client_id,
                             ClientHealthDaily.day >= aware(start).date(), ClientHealthDaily.day <= aware(end).date())
                      .order_by(ClientHealthDaily.day)).all()
    return [{"day": r.day, "score": r.score, "level": r.level, "alert_count": r.alert_count} for r in rows]


def latest_health(db: Session, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, ClientHealthDaily]:
    """Último puntaje guardado de cada cliente."""
    if not client_ids:
        return {}
    h = ClientHealthDaily
    latest = (select(h.client_id, func.max(h.day).label("day"))
              .where(h.client_id.in_(client_ids)).group_by(h.client_id).subquery())
    rows = db.execute(select(h).join(latest, (h.client_id == latest.c.client_id) & (h.day == latest.c.day))).scalars()
    return {r.client_id: r for r in rows}


def latest_health_subquery():
    """(client_id, level, score) del último día de cada cliente, para filtrar y ordenar la lista."""
    h = ClientHealthDaily
    latest = select(h.client_id, func.max(h.day).label("day")).group_by(h.client_id).subquery()
    return (select(h.client_id, h.level, h.score, h.alert_count)
            .join(latest, (h.client_id == latest.c.client_id) & (h.day == latest.c.day))
            .subquery())
