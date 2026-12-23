"""Evaluación de las reglas de alerta (`AlertRule`), cada minuto desde `workers/alerts.py`.

Cada tipo de regla tiene un medidor que devuelve, por entidad (cliente, router, AP o sistema),
un `Measurement` con el valor observado y si cruza el umbral (`breached`) o ya volvió a la
normalidad (`cleared`). Entre ambos hay histéresis para que una alerta no se abra y cierre a
cada ronda. Una entidad que deja de medirse (sin datos) cierra su alerta.

Tipos y unidades (ver `app/models/alert.py`):
- Tráfico: `client_high_usage` (% del plan), `link_saturation` (% de la capacidad del router).
- APs: `ap_down` (minutos sin respuesta), `ap_low_signal` (dBm), `ap_low_ccq` (%),
  `ap_stations_drop` (% de estaciones perdidas respecto del máximo reciente).
- Routers: `device_cpu`, `device_memory`, `device_disk` (%), `device_temperature` (°C).
- Respaldos: `backup_system`, `backup_router` (horas desde el último respaldo correcto).

Las notificaciones se agrupan: un mensaje por regla y ronda, no uno por entidad.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.alert import (
    BACKUP_KIND_ROUTER,
    BACKUP_KIND_SYSTEM,
    EXTERNAL_CHANNELS,
    RULE_AP_DOWN,
    RULE_AP_LOW_CCQ,
    RULE_AP_LOW_SIGNAL,
    RULE_AP_STATIONS_DROP,
    RULE_BACKUP_ROUTER,
    RULE_BACKUP_SYSTEM,
    RULE_CLIENT_HIGH_USAGE,
    RULE_DEVICE_CPU,
    RULE_DEVICE_DISK,
    RULE_DEVICE_MEMORY,
    RULE_DEVICE_TEMPERATURE,
    RULE_LINK_SATURATION,
    RULE_TYPES,
    SEVERITY_CRITICAL,
    SEVERITY_WARNING,
    AlertEvent,
    AlertRule,
    BackupRun,
)
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpSample, AccessPointSnmpStatus
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.map_topology import MapAccessPoint
from app.models.plan import Plan
from app.models.router import Router
from app.models.router_resource_sample import RouterResourceSample
from app.models.traffic_sample import TrafficSample
from app.services.alerts import events as alert_events
from app.services.notifications.email import html_to_text
from app.services.notifications.telegram import escape_html

logger = logging.getLogger(__name__)

# La ventana debe estar cubierta al menos en esta fracción para evaluar tráfico (evita falsos
# positivos justo después de arrancar el sondeo o tras un hueco de datos).
MIN_WINDOW_COVERAGE = 0.7
MIN_SAMPLES = 3
MAX_LISTED = 15
STATIONS_DROP_MIN_BASELINE = 3
STATIONS_BASELINE_MIN_MINUTES = 15


@dataclass(frozen=True)
class RuleSpec:
    label: str                 # nombre del tipo (mensajes)
    status_label: str          # etiqueta en la línea de tiempo del evento
    unit: str                  # "%", "dBm", "°C", "min", "h"
    higher_is_worse: bool      # True: alerta si value >= umbral; False: si value < umbral
    margin: float              # histéresis para cerrar
    entity: str                # tipo de entidad del evento
    severity: str = SEVERITY_WARNING


SPECS: dict[str, RuleSpec] = {
    RULE_CLIENT_HIGH_USAGE: RuleSpec("Consumo alto de clientes", "Consumo alto", "%", True, 10, "Client"),
    RULE_LINK_SATURATION: RuleSpec("Saturación de enlace", "Enlace saturado", "%", True, 10, "Router"),
    RULE_AP_DOWN: RuleSpec("AP sin respuesta", "Fuera de línea", "min", True, 0, "AccessPoint", SEVERITY_CRITICAL),
    RULE_AP_LOW_SIGNAL: RuleSpec("Señal baja en AP", "Señal baja", "dBm", False, 3, "AccessPoint"),
    RULE_AP_LOW_CCQ: RuleSpec("CCQ bajo en AP", "CCQ bajo", "%", False, 5, "AccessPoint"),
    RULE_AP_STATIONS_DROP: RuleSpec("Caída de estaciones en AP", "Estaciones caídas", "%", True, 0, "AccessPoint"),
    RULE_DEVICE_CPU: RuleSpec("CPU alta en router", "CPU alta", "%", True, 10, "Router"),
    RULE_DEVICE_MEMORY: RuleSpec("Memoria alta en router", "Memoria alta", "%", True, 5, "Router"),
    RULE_DEVICE_TEMPERATURE: RuleSpec("Temperatura alta en router", "Temperatura alta", "°C", True, 5, "Router"),
    RULE_DEVICE_DISK: RuleSpec("Disco casi lleno en router", "Disco casi lleno", "%", True, 5, "Router"),
    RULE_BACKUP_SYSTEM: RuleSpec("Respaldo del sistema", "Sin respaldo reciente", "h", True, 0, "System"),
    RULE_BACKUP_ROUTER: RuleSpec("Respaldo de routers", "Sin respaldo reciente", "h", True, 0, "Router"),
}
assert set(SPECS) == set(RULE_TYPES)

_DIRECTION_LABEL = {"down": "bajada", "up": "subida", "both": "bajada/subida"}


@dataclass
class Measurement:
    entity_type: str
    entity_id: Any
    entity_name: str
    value: float
    breached: bool
    cleared: bool
    line: str                          # detalle para el mensaje agrupado (HTML)
    details: dict[str, Any] = field(default_factory=dict)


# ── Utilidades ───────────────────────────────────────────────────────────────
def format_bps(bps: float) -> str:
    bps = float(bps or 0)
    for unit, factor in (("Gbps", 1e9), ("Mbps", 1e6), ("kbps", 1e3)):
        if bps >= factor:
            return f"{bps / factor:.1f} {unit}"
    return f"{bps:.0f} bps"


def format_value(rule_type: str, value: float) -> str:
    spec = SPECS[rule_type]
    if value == float("inf"):
        return "nunca"
    if spec.unit == "h":
        return f"{value:.0f} h"
    if spec.unit == "min":
        return f"{value:.0f} min"
    return f"{value:.0f}{'' if spec.unit == '%' else ' '}{spec.unit}"


def _aware(value: datetime | None, ref: datetime) -> datetime | None:
    """SQLite devuelve datetimes sin zona: se asume la del instante de referencia."""
    if value is None or value.tzinfo is not None or ref.tzinfo is None:
        return value
    return value.replace(tzinfo=ref.tzinfo)


def _covered(count: int, first: datetime | None, last: datetime | None, window: timedelta) -> bool:
    if count < MIN_SAMPLES or first is None or last is None:
        return False
    return (last - first) >= window * MIN_WINDOW_COVERAGE


def _level(rule: AlertRule, value: float) -> tuple[bool, bool]:
    """(breached, cleared) con histéresis según el sentido del tipo de regla."""
    spec = SPECS[rule.rule_type]
    th = rule.threshold
    if spec.higher_is_worse:
        return value >= th, value < th - spec.margin
    return value < th, value >= th + spec.margin


def _measurement(rule: AlertRule, entity_type: str, entity_id, name: str, value: float,
                 extra: str = "", details: dict | None = None) -> Measurement:
    breached, cleared = _level(rule, value)
    line = f"• {escape_html(name)} — <b>{format_value(rule.rule_type, value)}</b>{extra}"
    return Measurement(entity_type, entity_id, name, value, breached, cleared, line,
                       {"value": round(value, 1) if value != float("inf") else None, **(details or {})})


def _percent(direction: str, down: float, up: float, cap_down: float, cap_up: float) -> float:
    down_pct = (down / cap_down * 100) if cap_down > 0 else 0.0
    up_pct = (up / cap_up * 100) if cap_up > 0 else 0.0
    if direction == "down":
        return down_pct
    if direction == "up":
        return up_pct
    return max(down_pct, up_pct)


def _traffic_extra(down: float, up: float, cap_down: float, cap_up: float) -> str:
    return f" (↓ {format_bps(down)} / {format_bps(cap_down)} · ↑ {format_bps(up)} / {format_bps(cap_up)})"


def _plan_bps(plan: Plan) -> tuple[float, float]:
    down_kbps = plan.speed_down_kbps or (plan.speed_down_mbps or 0) * 1000
    up_kbps = plan.speed_up_kbps or (plan.speed_up_mbps or 0) * 1000
    return float(down_kbps) * 1000, float(up_kbps) * 1000


def _routers(db: Session, rule: AlertRule) -> list[Router]:
    q = db.query(Router).filter(Router.active.is_(True))
    if rule.router_id:
        q = q.filter(Router.id == rule.router_id)
    return q.all()


# ── Tráfico ──────────────────────────────────────────────────────────────────
def measure_clients(db: Session, rule: AlertRule, now: datetime, _open: dict) -> dict[str, Measurement]:
    window = timedelta(minutes=max(1, rule.duration_minutes))
    q = (
        db.query(
            TrafficSample.client_id,
            func.avg(TrafficSample.rx_rate),
            func.avg(TrafficSample.tx_rate),
            func.count(),
            func.min(TrafficSample.timestamp),
            func.max(TrafficSample.timestamp),
        )
        .filter(TrafficSample.client_id.isnot(None), TrafficSample.timestamp >= now - window)
    )
    if rule.router_id:
        q = q.filter(TrafficSample.router_id == rule.router_id)
    stats = {
        r[0]: r for r in q.group_by(TrafficSample.client_id).all()
        if _covered(int(r[3] or 0), _aware(r[4], now), _aware(r[5], now), window)
    }
    if not stats:
        return {}
    plans = (
        db.query(ClientPlan.cliente_id, Plan, Client.full_name)
        .join(Plan, Plan.id == ClientPlan.plan_id)
        .join(Client, Client.id == ClientPlan.cliente_id)
        .filter(ClientPlan.estado == "activo", ClientPlan.cliente_id.in_(list(stats)))
        .all()
    )
    result: dict[str, Measurement] = {}
    for client_id, plan, full_name in plans:
        key = str(client_id)
        if key in result:
            continue
        cap_down, cap_up = _plan_bps(plan)
        if cap_down <= 0 and cap_up <= 0:
            continue
        _, avg_rx, avg_tx, *_ = stats[client_id]
        down, up = float(avg_rx or 0), float(avg_tx or 0)
        result[key] = _measurement(
            rule, "Client", client_id, full_name, _percent(rule.direction, down, up, cap_down, cap_up),
            _traffic_extra(down, up, cap_down, cap_up),
            {"down_bps": round(down), "up_bps": round(up),
             "capacity_down_bps": round(cap_down), "capacity_up_bps": round(cap_up)},
        )
    return result


def measure_link_saturation(db: Session, rule: AlertRule, now: datetime, _open: dict) -> dict[str, Measurement]:
    window = timedelta(minutes=max(1, rule.duration_minutes))
    per_tick = (
        db.query(
            TrafficSample.router_id.label("router_id"),
            TrafficSample.timestamp.label("ts"),
            func.sum(TrafficSample.rx_rate).label("rx"),
            func.sum(TrafficSample.tx_rate).label("tx"),
        )
        .filter(TrafficSample.client_id.isnot(None), TrafficSample.timestamp >= now - window)
    )
    if rule.router_id:
        per_tick = per_tick.filter(TrafficSample.router_id == rule.router_id)
    per_tick = per_tick.group_by(TrafficSample.router_id, TrafficSample.timestamp).subquery()
    rows = (
        db.query(per_tick.c.router_id, func.avg(per_tick.c.rx), func.avg(per_tick.c.tx),
                 func.count(), func.min(per_tick.c.ts), func.max(per_tick.c.ts))
        .group_by(per_tick.c.router_id)
        .all()
    )
    if not rows:
        return {}
    routers = {r.id: r for r in db.query(Router).filter(Router.id.in_([row[0] for row in rows])).all()}
    result: dict[str, Measurement] = {}
    for router_id, avg_rx, avg_tx, count, first, last in rows:
        router = routers.get(router_id)
        if router is None or not router.active:
            continue
        if not _covered(int(count or 0), _aware(first, now), _aware(last, now), window):
            continue
        cap_down = float(router.bandwidth_down or 0) * 1e6
        cap_up = float(router.bandwidth_up or 0) * 1e6
        if cap_down <= 0 and cap_up <= 0:
            continue  # sin capacidad configurada no hay saturación que medir
        down, up = float(avg_rx or 0), float(avg_tx or 0)
        result[str(router_id)] = _measurement(
            rule, "Router", router_id, router.name, _percent(rule.direction, down, up, cap_down, cap_up),
            _traffic_extra(down, up, cap_down, cap_up),
            {"down_bps": round(down), "up_bps": round(up),
             "capacity_down_bps": round(cap_down), "capacity_up_bps": round(cap_up)},
        )
    return result


# ── APs ──────────────────────────────────────────────────────────────────────
def _aps(db: Session, rule: AlertRule) -> list[tuple[MapAccessPoint, AccessPointSnmpStatus]]:
    q = (
        db.query(MapAccessPoint, AccessPointSnmpStatus)
        .join(AccessPointSnmpStatus, AccessPointSnmpStatus.ap_id == MapAccessPoint.id)
        .filter(MapAccessPoint.active.is_(True), MapAccessPoint.snmp_enabled.is_(True))
    )
    if rule.router_id:
        q = q.filter(MapAccessPoint.router_id == rule.router_id)
    return q.all()


def measure_ap_down(db: Session, rule: AlertRule, now: datetime, _open: dict) -> dict[str, Measurement]:
    result: dict[str, Measurement] = {}
    for ap, status in _aps(db, rule):
        if status.status == "unknown":
            continue
        if status.status != "offline":
            result[str(ap.id)] = Measurement("AccessPoint", ap.id, ap.name, 0, False, True, "")
            continue
        outage = (
            db.query(AccessPointOutage)
            .filter(AccessPointOutage.ap_id == ap.id, AccessPointOutage.ended_at.is_(None))
            .order_by(AccessPointOutage.started_at.desc())
            .first()
        )
        since = _aware(outage.started_at, now) if outage else _aware(status.last_ok_at, now)
        minutes = max(0.0, (now - since).total_seconds() / 60) if since else float(rule.duration_minutes)
        breached = minutes >= rule.duration_minutes
        reason = f" — {escape_html(status.error[:120])}" if status.error else ""
        line = f"• {escape_html(ap.name)} ({escape_html(ap.ip or '')}) — sin respuesta hace <b>{minutes:.0f} min</b>{reason}"
        result[str(ap.id)] = Measurement(
            "AccessPoint", ap.id, ap.name, minutes, breached, False, line,
            {"value": round(minutes), "ip": ap.ip, "error": status.error},
        )
    return result


def _ap_metric_avg(db: Session, ap_ids: list, column, since: datetime) -> dict:
    if not ap_ids:
        return {}
    rows = (
        db.query(AccessPointSnmpSample.ap_id, func.avg(column), func.count(column))
        .filter(AccessPointSnmpSample.ap_id.in_(ap_ids), AccessPointSnmpSample.timestamp >= since,
                column.isnot(None))
        .group_by(AccessPointSnmpSample.ap_id)
        .all()
    )
    return {ap_id: float(avg) for ap_id, avg, count in rows if count}


def _measure_ap_metric(db: Session, rule: AlertRule, now: datetime, column, current_attr: str,
                       extra_fn: Callable[[AccessPointSnmpStatus], str]) -> dict[str, Measurement]:
    aps = [(ap, st) for ap, st in _aps(db, rule) if st.status != "offline"]
    since = now - timedelta(minutes=max(1, rule.duration_minutes))
    avgs = _ap_metric_avg(db, [ap.id for ap, _ in aps], column, since) if rule.duration_minutes else {}
    result: dict[str, Measurement] = {}
    for ap, st in aps:
        value = avgs.get(ap.id) if rule.duration_minutes else getattr(st, current_attr)
        if value is None:
            continue
        result[str(ap.id)] = _measurement(rule, "AccessPoint", ap.id, ap.name, float(value), extra_fn(st))
    return result


def measure_ap_signal(db: Session, rule: AlertRule, now: datetime, _open: dict) -> dict[str, Measurement]:
    return _measure_ap_metric(
        db, rule, now, AccessPointSnmpSample.signal_dbm, "signal_dbm",
        lambda st: f" (ruido {st.noise_dbm:.0f} dBm)" if st.noise_dbm is not None else "",
    )


def measure_ap_ccq(db: Session, rule: AlertRule, now: datetime, _open: dict) -> dict[str, Measurement]:
    return _measure_ap_metric(
        db, rule, now, AccessPointSnmpSample.ccq, "ccq",
        lambda st: f" (señal {st.signal_dbm:.0f} dBm)" if st.signal_dbm is not None else "",
    )


def measure_ap_stations(db: Session, rule: AlertRule, now: datetime, open_events: dict) -> dict[str, Measurement]:
    """% de estaciones perdidas respecto del máximo reciente (o del registrado al abrir la alerta)."""
    aps = [(ap, st) for ap, st in _aps(db, rule) if st.status != "offline" and st.connected_stations is not None]
    if not aps:
        return {}
    since = now - timedelta(minutes=max(STATIONS_BASELINE_MIN_MINUTES, rule.duration_minutes))
    rows = (
        db.query(AccessPointSnmpSample.ap_id, func.max(AccessPointSnmpSample.connected_stations))
        .filter(AccessPointSnmpSample.ap_id.in_([ap.id for ap, _ in aps]),
                AccessPointSnmpSample.timestamp >= since)
        .group_by(AccessPointSnmpSample.ap_id)
        .all()
    )
    recent_max = {ap_id: int(m or 0) for ap_id, m in rows}
    result: dict[str, Measurement] = {}
    for ap, st in aps:
        current = int(st.connected_stations or 0)
        event = open_events.get(str(ap.id))
        baseline = int((event.details or {}).get("baseline", 0)) if event else recent_max.get(ap.id, current)
        baseline = max(baseline, current)
        if baseline < STATIONS_DROP_MIN_BASELINE:
            result[str(ap.id)] = Measurement("AccessPoint", ap.id, ap.name, 0, False, True, "")
            continue
        drop = (baseline - current) / baseline * 100
        breached = drop >= rule.threshold and (baseline - current) >= 2
        cleared = drop < rule.threshold / 2
        line = (f"• {escape_html(ap.name)} — <b>{current}</b> de {baseline} estaciones "
                f"(−{drop:.0f}%)")
        result[str(ap.id)] = Measurement(
            "AccessPoint", ap.id, ap.name, drop, breached, cleared, line,
            {"value": round(drop), "baseline": baseline, "current": current},
        )
    return result


# ── Salud de routers ─────────────────────────────────────────────────────────
def _measure_router_resource(db: Session, rule: AlertRule, now: datetime, expr, extra_fn=None) -> dict[str, Measurement]:
    routers = {r.id: r for r in _routers(db, rule)}
    if not routers:
        return {}
    window = timedelta(minutes=max(1, rule.duration_minutes))
    rows = (
        db.query(RouterResourceSample.router_id, func.avg(expr), func.count(expr))
        .filter(RouterResourceSample.router_id.in_(list(routers)),
                RouterResourceSample.timestamp >= now - window)
        .group_by(RouterResourceSample.router_id)
        .all()
    )
    result: dict[str, Measurement] = {}
    for router_id, avg, count in rows:
        if not count or avg is None:
            continue
        router = routers[router_id]
        result[str(router_id)] = _measurement(rule, "Router", router_id, router.name, float(avg))
    return result


def measure_cpu(db, rule, now, _open):
    return _measure_router_resource(db, rule, now, RouterResourceSample.cpu_load)


def measure_temperature(db, rule, now, _open):
    return _measure_router_resource(db, rule, now, RouterResourceSample.temperature)


def measure_memory(db, rule, now, _open):
    used = (1 - RouterResourceSample.free_memory * 1.0 / func.nullif(RouterResourceSample.total_memory, 0)) * 100
    return _measure_router_resource(db, rule, now, used)


def measure_disk(db, rule, now, _open):
    used = (1 - RouterResourceSample.free_disk * 1.0 / func.nullif(RouterResourceSample.total_disk, 0)) * 100
    return _measure_router_resource(db, rule, now, used)


# ── Respaldos ────────────────────────────────────────────────────────────────
def _backup_measurement(db: Session, rule: AlertRule, now: datetime, kind: str, target_id: str,
                        entity_type: str, entity_id, name: str) -> Measurement:
    runs = db.query(BackupRun).filter(BackupRun.kind == kind, BackupRun.target_id == target_id)
    latest = runs.order_by(BackupRun.created_at.desc()).first()
    last_ok = runs.filter(BackupRun.status == "ok").order_by(BackupRun.created_at.desc()).first()
    hours = (now - _aware(last_ok.created_at, now)).total_seconds() / 3600 if last_ok else float("inf")
    failed = latest is not None and latest.status == "error"
    breached = failed or hours >= rule.threshold
    cleared = not failed and hours < rule.threshold
    if failed:
        what = f"falló: {escape_html((latest.error or '')[:160])}"
    elif last_ok is None:
        what = "nunca se ha respaldado"
    else:
        what = f"último respaldo correcto hace <b>{hours:.0f} h</b>"
    return Measurement(
        entity_type, entity_id, name, hours, breached, cleared, f"• {escape_html(name)} — {what}",
        {"value": None if hours == float("inf") else round(hours, 1), "failed": failed,
         "error": latest.error if failed else None},
    )


def measure_backup_system(db, rule, now, _open):
    return {"system": _backup_measurement(db, rule, now, BACKUP_KIND_SYSTEM, "system",
                                          "System", "system", "Base de datos ISPSETUP")}


def measure_backup_router(db, rule, now, _open):
    return {
        str(r.id): _backup_measurement(db, rule, now, BACKUP_KIND_ROUTER, str(r.id), "Router", r.id, r.name)
        for r in _routers(db, rule)
    }


MEASURES: dict[str, Callable[[Session, AlertRule, datetime, dict], dict[str, Measurement]]] = {
    RULE_CLIENT_HIGH_USAGE: measure_clients,
    RULE_LINK_SATURATION: measure_link_saturation,
    RULE_AP_DOWN: measure_ap_down,
    RULE_AP_LOW_SIGNAL: measure_ap_signal,
    RULE_AP_LOW_CCQ: measure_ap_ccq,
    RULE_AP_STATIONS_DROP: measure_ap_stations,
    RULE_DEVICE_CPU: measure_cpu,
    RULE_DEVICE_MEMORY: measure_memory,
    RULE_DEVICE_TEMPERATURE: measure_temperature,
    RULE_DEVICE_DISK: measure_disk,
    RULE_BACKUP_SYSTEM: measure_backup_system,
    RULE_BACKUP_ROUTER: measure_backup_router,
}
assert set(MEASURES) == set(RULE_TYPES)


# ── Mensajes ─────────────────────────────────────────────────────────────────
def criteria_text(rule: AlertRule) -> str:
    spec = SPECS[rule.rule_type]
    t = rule.rule_type
    if t == RULE_AP_DOWN:
        return f"sin respuesta ≥ {rule.duration_minutes} min"
    if t in (RULE_BACKUP_SYSTEM, RULE_BACKUP_ROUTER):
        return f"sin respaldo correcto en {rule.threshold} h, o el último falló"
    if t == RULE_AP_STATIONS_DROP:
        return f"pierde ≥ {rule.threshold}% de sus estaciones"
    op = "≥" if spec.higher_is_worse else "<"
    th = format_value(t, rule.threshold)
    base = f"{op} {th}"
    if t in (RULE_CLIENT_HIGH_USAGE, RULE_LINK_SATURATION):
        base += f" ({_DIRECTION_LABEL.get(rule.direction, rule.direction)})"
    if rule.duration_minutes:
        base += f" durante {rule.duration_minutes} min"
    return base


def _title(rule: AlertRule, m: Measurement) -> str:
    spec = SPECS[rule.rule_type]
    t = rule.rule_type
    if t == RULE_AP_DOWN:
        return f"AP fuera de línea: {m.entity_name}"
    if t in (RULE_BACKUP_SYSTEM, RULE_BACKUP_ROUTER):
        return f"{'Respaldo fallido' if m.details.get('failed') else 'Sin respaldo reciente'}: {m.entity_name}"
    if t == RULE_AP_STATIONS_DROP:
        return f"Caída de estaciones (−{m.value:.0f}%): {m.entity_name}"
    if t == RULE_CLIENT_HIGH_USAGE:
        return f"Consumo al {m.value:.0f}% del plan: {m.entity_name}"
    if t == RULE_LINK_SATURATION:
        return f"Enlace saturado al {m.value:.0f}%: {m.entity_name}"
    return f"{spec.status_label} ({format_value(t, m.value)}): {m.entity_name}"


def format_rule_message(rule: AlertRule, opened: list[Measurement], resolved_names: list[str],
                        router_name: str | None = None) -> tuple[str | None, str | None]:
    """Devuelve (html de alertas nuevas, html de recuperaciones) para una ronda de una regla."""
    spec = SPECS[rule.rule_type]
    scope = f" · {escape_html(router_name)}" if router_name else ""
    icon = "🔴" if spec.severity == SEVERITY_CRITICAL else "🟠"
    opened_html = None
    if opened:
        items = sorted(opened, key=lambda m: m.value, reverse=spec.higher_is_worse)
        lines = [f"<b>{icon} {spec.label}</b>", f"<b>Regla:</b> {escape_html(rule.name)}{scope}",
                 f"<b>Criterio:</b> {criteria_text(rule)}"]
        lines += [m.line for m in items[:MAX_LISTED]]
        if len(items) > MAX_LISTED:
            lines.append(f"… y {len(items) - MAX_LISTED} más")
        opened_html = "\n".join(lines)
    resolved_html = None
    if resolved_names:
        lines = [f"<b>🟢 {spec.label} — normalizado</b>", f"<b>Regla:</b> {escape_html(rule.name)}{scope}"]
        lines += [f"• {escape_html(n)}" for n in resolved_names[:MAX_LISTED]]
        if len(resolved_names) > MAX_LISTED:
            lines.append(f"… y {len(resolved_names) - MAX_LISTED} más")
        resolved_html = "\n".join(lines)
    return opened_html, resolved_html


# ── Evaluación ───────────────────────────────────────────────────────────────
Notifier = Callable[..., None]


def _default_notifier(**kwargs) -> None:
    from app.workers.notifications import send_alert

    send_alert.delay(**kwargs)


def _dedup_key(rule: AlertRule, entity_id) -> str:
    return f"rule:{rule.id}:{entity_id}"


def evaluate_rule(db: Session, rule: AlertRule, now: datetime, notify: Notifier | None = None) -> dict[str, int]:
    """Evalúa una regla, abre/cierra eventos y encola las notificaciones agrupadas."""
    notify = notify or _default_notifier
    spec = SPECS[rule.rule_type]
    open_events = {
        e.entity_id: e
        for e in db.query(AlertEvent).filter(AlertEvent.rule_id == rule.id, AlertEvent.resolved_at.is_(None)).all()
    }
    measured = MEASURES[rule.rule_type](db, rule, now, open_events)

    opened: list[Measurement] = []
    resolved_names: list[str] = []
    notified_resolved = False

    for entity_id, m in measured.items():
        if not m.breached:
            continue
        details = {**m.details, "threshold": rule.threshold, "duration_minutes": rule.duration_minutes,
                   "unit": spec.unit}
        existing = open_events.get(entity_id)
        if existing is not None and rule.rule_type == RULE_AP_STATIONS_DROP:
            details["baseline"] = (existing.details or {}).get("baseline", details.get("baseline"))
        _, created = alert_events.open_or_update(
            db,
            dedup_key=_dedup_key(rule, entity_id),
            alert_type=rule.rule_type,
            severity=spec.severity,
            entity_type=m.entity_type,
            entity_id=entity_id,
            entity_name=m.entity_name,
            title=_title(rule, m),
            now=now,
            details=details,
            rule_id=rule.id,
            status_label=spec.status_label,
        )
        if created:
            opened.append(m)

    for entity_id, event in open_events.items():
        m = measured.get(entity_id)
        if m is None or (m.cleared and not m.breached):
            alert_events.close_event(event, now, "Normalizado")
            if event.notified:
                notified_resolved = True
            resolved_names.append(event.entity_name)
    db.commit()

    channels = [c for c in (rule.channels or []) if c in EXTERNAL_CHANNELS]
    router_name = None
    if rule.router_id:
        router = db.get(Router, rule.router_id)
        router_name = router.name if router else None
    opened_html, resolved_html = format_rule_message(rule, opened, resolved_names, router_name)

    if channels and opened_html:
        try:
            notify(
                kind="rule", device_id=str(rule.id), device_name=rule.name,
                event_type=rule.rule_type, html_text=opened_html, channels=channels,
                subject=f"Alerta: {rule.name} ({len(opened)})",
                payload={"rule_type": rule.rule_type, "entities": [str(m.entity_id) for m in opened]},
            )
            for m in opened:
                ev = alert_events.find_open(db, _dedup_key(rule, m.entity_id))
                if ev is not None:
                    ev.notified = True
                    ev.message = html_to_text(opened_html)
            db.commit()
        except Exception as exc:
            logger.warning("No se pudo encolar la alerta de la regla %s: %s", rule.name, exc)

    if channels and resolved_html and rule.notify_recovery and notified_resolved:
        try:
            notify(
                kind="rule", device_id=str(rule.id), device_name=rule.name,
                event_type=f"{rule.rule_type}_recovery", html_text=resolved_html, channels=channels,
                subject=f"Normalizado: {rule.name}",
                payload={"rule_type": rule.rule_type, "recovery": True},
            )
        except Exception as exc:
            logger.warning("No se pudo encolar la recuperación de la regla %s: %s", rule.name, exc)

    return {"measured": len(measured), "opened": len(opened), "resolved": len(resolved_names)}


def close_orphan_events(db: Session, now: datetime) -> int:
    """Cierra eventos de reglas que se desactivaron o eliminaron."""
    active_ids = [r.id for r in db.query(AlertRule.id).filter(AlertRule.enabled.is_(True)).all()]
    q = db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None), AlertEvent.alert_type.in_(RULE_TYPES))
    if active_ids:
        q = q.filter((AlertEvent.rule_id.is_(None)) | (AlertEvent.rule_id.notin_(active_ids)))
    closed = 0
    for event in q.all():
        alert_events.close_event(event, now, "Regla desactivada")
        closed += 1
    if closed:
        db.commit()
    return closed


def evaluate_all(db: Session, now: datetime, notify: Notifier | None = None) -> dict[str, Any]:
    close_orphan_events(db, now)
    summary: dict[str, Any] = {"rules": 0, "opened": 0, "resolved": 0}
    for rule in db.query(AlertRule).filter(AlertRule.enabled.is_(True)).all():
        try:
            res = evaluate_rule(db, rule, now, notify=notify)
        except Exception as exc:
            db.rollback()
            logger.exception("Error evaluando la regla de alerta %s: %s", rule.name, exc)
            continue
        summary["rules"] += 1
        summary["opened"] += res["opened"]
        summary["resolved"] += res["resolved"]
    return summary
