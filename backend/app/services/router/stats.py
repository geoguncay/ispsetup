"""Estadísticas de un router: disponibilidad (desde los eventos de conexión) y clientes con más consumo."""
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.models.traffic_sample import TrafficSample
from app.models.traffic_rollup import RES_1D, RES_1H, RES_5M, TrafficClientRollup
from app.services import traffic_rollups
from app.services.audit_service import AuditAction

PERIODS = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7), "30d": timedelta(days=30)}
MAX_OUTAGE_ROWS = 10
TOP_LIMIT = 20


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def availability(db: Session, router_id: uuid.UUID, start: datetime, end: datetime,
                 entity_type: str = "Router") -> dict:
    """
    Disponibilidad del router (o del balanceador, con entity_type="LoadBalancer") en [start, end]
    a partir de sus eventos de conexión (GATEWAY_ONLINE/OFFLINE o LOAD_BALANCER_ONLINE/OFFLINE).
    Antes del primer evento registrado el estado se desconoce, así que el cálculo empieza ahí
    (`observed_seconds` dice cuánto del periodo se pudo medir).
    """
    if entity_type == "LoadBalancer":
        online, offline = AuditAction.LOAD_BALANCER_ONLINE, AuditAction.LOAD_BALANCER_OFFLINE
    else:
        online, offline = AuditAction.GATEWAY_ONLINE, AuditAction.GATEWAY_OFFLINE
    base = db.query(AuditLog).filter(
        AuditLog.entity_type == entity_type, AuditLog.entity_id == str(router_id),
        AuditLog.action.in_([online, offline]),
    )
    previous = base.filter(AuditLog.created_at < start).order_by(AuditLog.created_at.desc()).first()
    events = base.filter(AuditLog.created_at >= start, AuditLog.created_at <= end).order_by(AuditLog.created_at).all()

    state = previous.action if previous else None
    cursor = start if previous else None
    down_since: datetime | None = start if state == offline else None
    # Una caída que ya estaba abierta al empezar el periodo se recorta: su inicio real es anterior.
    clipped = down_since is not None
    down_seconds = 0.0
    observed_start: datetime | None = start if previous else None
    outages: list[dict] = []

    def close_outage(at: datetime) -> None:
        nonlocal down_since, down_seconds, clipped
        if down_since is not None:
            down_seconds += (at - down_since).total_seconds()
            outages.append({"started_at": down_since, "ended_at": at,
                            "duration_seconds": int((at - down_since).total_seconds()), "ongoing": False,
                            "started_before_period": clipped})
            down_since, clipped = None, False

    for event in events:
        at = _aware(event.created_at)
        if cursor is None:  # primer evento: desde aquí se conoce el estado
            observed_start, cursor = at, at
        if event.action == offline and state != offline:
            down_since, clipped = at, False
        elif event.action == online and state == offline:
            close_outage(at)
        state = event.action

    if down_since is not None:
        down_seconds += (end - down_since).total_seconds()
        outages.append({"started_at": down_since, "ended_at": None,
                        "duration_seconds": int((end - down_since).total_seconds()), "ongoing": True,
                        "started_before_period": clipped})

    observed = (end - observed_start).total_seconds() if observed_start else 0.0
    outages.sort(key=lambda o: o["started_at"], reverse=True)
    return {
        "availability_pct": round(max(0.0, observed - down_seconds) * 100 / observed, 2) if observed > 0 else None,
        "outages": len(outages),
        "down_seconds": int(down_seconds),
        "observed_seconds": int(observed),
        "recent_outages": outages[:MAX_OUTAGE_ROWS],
    }


def top_clients(db: Session, router_id: uuid.UUID, start: datetime, end: datetime, limit: int = TOP_LIMIT) -> dict:
    """Clientes y equipos aún sin asignar, ordenados por consumo y peso en el router."""
    clients = db.query(Client).filter(Client.router_id == router_id).all()
    client_ids = [c.id for c in clients]
    totals = traffic_rollups.totals_by_client(db, start, end, client_ids)
    rollups_ready = totals is not None
    if totals is None:
        totals = dict(db.query(
            TrafficSample.client_id,
            func.sum(TrafficSample.rx_delta_bytes + TrafficSample.tx_delta_bytes),
        ).filter(
            TrafficSample.router_id == router_id,
            TrafficSample.client_id.in_(client_ids) if client_ids else False,
            TrafficSample.timestamp >= start,
            TrafficSample.timestamp < end,
            TrafficSample.interface_name.is_(None),
        ).group_by(TrafficSample.client_id).all())
        totals = {
            (cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))): int(used or 0)
            for cid, used in totals.items()
        }

    pending = db.query(
        TrafficSample.ip_address,
        func.sum(TrafficSample.rx_delta_bytes + TrafficSample.tx_delta_bytes),
    ).filter(
        TrafficSample.router_id == router_id,
        TrafficSample.client_id.is_(None),
        TrafficSample.ip_address.isnot(None),
        TrafficSample.interface_name.is_(None),
        TrafficSample.timestamp >= start,
        TrafficSample.timestamp < end,
    ).group_by(TrafficSample.ip_address).all()
    pending = [(ip, int(used or 0)) for ip, used in pending if used]

    if not rollups_ready and not pending:
        return {"ready": False, "total_bytes": 0, "clients": []}

    grand_total = sum(totals.values()) + sum(used for _, used in pending)
    by_id = {c.id: c for c in clients}
    ranked_clients = sorted(((cid, used) for cid, used in totals.items() if used > 0 and cid in by_id),
                            key=lambda item: item[1], reverse=True)
    ranked_devices = sorted(pending, key=lambda item: item[1], reverse=True)
    ranked = sorted(
        [(used, "client", cid) for cid, used in ranked_clients]
        + [(used, "device", ip) for ip, used in ranked_devices],
        key=lambda item: item[0], reverse=True,
    )[:limit]
    plans = _active_plans(db, [key for _, kind, key in ranked if kind == "client"])

    rows = []
    for used, kind, key in ranked:
        if kind == "client":
            client = by_id[key]
            plan = plans.get(key)
            rows.append({
                "client_id": key, "ip_address": client.static_ip.ip if client.static_ip else None,
                "name": client.full_name, "plan_name": plan.name if plan else None,
                "total_bytes": used,
                "share_pct": round(used * 100 / grand_total, 1) if grand_total else 0.0,
            })
        else:
            rows.append({
                "client_id": None, "ip_address": key, "name": f"🛜 {key}", "plan_name": None,
                "total_bytes": used,
                "share_pct": round(used * 100 / grand_total, 1) if grand_total else 0.0,
            })
    return {"ready": True, "total_bytes": grand_total, "clients": rows}


def consumption(db: Session, router_id: uuid.UUID, start: datetime, end: datetime, unit: str, local: ZoneInfo) -> dict:
    """
    Bajada y subida del router por hora o por día (suma de clientes). Mismo formato que los
    balanceadores, con una sola serie "total". Solo aparecen los intervalos con datos.
    """
    has_ip_samples = db.query(TrafficSample.timestamp).filter(
        TrafficSample.router_id == router_id,
        TrafficSample.ip_address.isnot(None),
        TrafficSample.interface_name.is_(None),
        TrafficSample.timestamp >= start,
        TrafficSample.timestamp < end,
    ).first() is not None
    if has_ip_samples:
        resolution = {"5min": RES_5M, "hour": RES_1H, "day": RES_1D}[unit]
        bucket = traffic_rollups.bucket_expr(db, TrafficSample.timestamp, resolution)
        rows = db.execute(
            select(
                bucket,
                func.sum(TrafficSample.rx_delta_bytes),
                func.sum(TrafficSample.tx_delta_bytes),
            ).where(
                TrafficSample.router_id == router_id,
                TrafficSample.interface_name.is_(None),
                or_(TrafficSample.client_id.isnot(None), TrafficSample.ip_address.isnot(None)),
                TrafficSample.timestamp >= start,
                TrafficSample.timestamp < end,
            ).group_by(bucket)
        ).all()
        rows = [(traffic_rollups.aware(traffic_rollups._to_dt(bucket_at)), int(rx or 0), int(tx or 0))
                for bucket_at, rx, tx in rows]
    else:
        rows = traffic_rollups.router_split_buckets(db, start, end, router_id) or []
    slots: dict[datetime, dict[str, int]] = {}
    for bucket, rx, tx in rows:
        if unit == "5min":
            utc = bucket.astimezone(UTC)
            slot = utc.replace(minute=utc.minute // 5 * 5, second=0, microsecond=0)
        elif unit == "hour":
            slot = bucket.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
        else:
            slot = bucket.astimezone(local).replace(hour=0, minute=0, second=0, microsecond=0)
        cur = slots.setdefault(slot, {"download_bytes": 0, "upload_bytes": 0})
        cur["download_bytes"] += rx
        cur["upload_bytes"] += tx
    return {
        "unit": unit,
        "buckets": [{"timestamp": key, "interfaces": {"total": value}} for key, value in sorted(slots.items())],
    }


def router_stats(db: Session, router_id: uuid.UUID, period: str, now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    start = now - PERIODS[period]
    unit = {"1h": "5min", "24h": "hour"}.get(period, "day")
    return {
        "period": period,
        "start": start,
        "end": now,
        "availability": availability(db, router_id, start, now),
        "top": top_clients(db, router_id, start, now),
        "consumption": consumption(db, router_id, start, now, unit, _local_timezone(db)),
    }


# ── parte comercial ──────────────────────────────────────────────────────────

# Una hora cuenta como "al tope del plan" si el promedio de esa hora llega a esta fracción del plan.
SATURATION_RATIO = 0.7
MIN_SATURATED_HOURS = 3
# Debajo de este consumo en el periodo un cliente se considera sin uso real.
MIN_USEFUL_BYTES = 1024 * 1024
LIST_LIMIT = 10
INACTIVE_LIMIT = 20


def _local_timezone(db: Session) -> ZoneInfo:
    row = db.query(SystemSettings.loc_timezone).first()
    try:
        return ZoneInfo((row[0] if row else None) or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _active_plans(db: Session, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, Plan]:
    if not client_ids:
        return {}
    return {
        row.cliente_id: row.plan
        for row in db.query(ClientPlan).filter(ClientPlan.cliente_id.in_(client_ids), ClientPlan.estado == "activo")
    }


def _plan_bps(plan: Plan) -> tuple[int, int]:
    """(bajada, subida) del plan en bps."""
    down = plan.speed_down_kbps * 1000 if plan.speed_down_kbps else plan.speed_down_mbps * 1_000_000
    up = plan.speed_up_kbps * 1000 if plan.speed_up_kbps else plan.speed_up_mbps * 1_000_000
    return down, up


def plan_mix(clients: list[Client], plans: dict[uuid.UUID, Plan]) -> dict:
    """Clientes activos por plan con su ingreso mensual, y por tipo de acceso."""
    by_plan: dict[str, dict] = {}
    access = {"static": 0, "pppoe": 0}
    for client in clients:
        if not client.active:
            continue
        plan = plans.get(client.id)
        row = by_plan.setdefault(plan.name if plan else "Sin plan", {
            "plan_name": plan.name if plan else "Sin plan", "clients": 0, "monthly_revenue": 0.0,
            "price": float(plan.price) if plan else 0.0,
        })
        row["clients"] += 1
        row["monthly_revenue"] += float(plan.price) if plan else 0.0
        access[client.access_method if client.access_method in access else "static"] += 1
    rows = sorted(by_plan.values(), key=lambda r: (-r["clients"], r["plan_name"]))
    for row in rows:
        row["monthly_revenue"] = round(row["monthly_revenue"], 2)
    return {
        "plans": rows,
        "access": access,
        "active_clients": sum(access.values()),
        "suspended_clients": sum(1 for c in clients if not c.active),
        "monthly_revenue": round(sum(r["monthly_revenue"] for r in rows), 2),
    }


def plan_pressure(db: Session, clients: list[Client], plans: dict[uuid.UUID, Plan],
                  start: datetime, end: datetime) -> dict:
    """
    Clientes que usan su plan casi al tope varias horas: candidatos a uno mayor. Se mide con el
    promedio horario de descarga y subida frente a la velocidad contratada (solo agregados de 1 h
    ya calculados).
    """
    if traffic_rollups.rollups_available(db, RES_1H) is None:
        return {"ready": False, "clients": []}
    rollup = TrafficClientRollup
    rows = db.query(rollup).filter(
        rollup.resolution == RES_1H, rollup.client_id.in_(list(plans)),
        rollup.bucket >= start, rollup.bucket < end,
    ).all()

    higher = db.query(Plan).order_by(Plan.speed_down_kbps, Plan.speed_down_mbps).all()
    stats_by_client: dict[uuid.UUID, dict] = {}
    for row in rows:
        plan = plans[row.client_id]
        plan_down, plan_up = _plan_bps(plan)
        if not row.samples or (row.rx_bytes + row.tx_bytes) <= 0:
            continue
        entry = stats_by_client.setdefault(row.client_id, {"active_hours": 0, "saturated_hours": 0, "peak_down": 0})
        entry["active_hours"] += 1
        entry["peak_down"] = max(entry["peak_down"], row.rx_rate_max)
        down_avg, up_avg = row.rx_rate_sum / row.samples, row.tx_rate_sum / row.samples
        if (plan_down and down_avg >= plan_down * SATURATION_RATIO) or (plan_up and up_avg >= plan_up * SATURATION_RATIO):
            entry["saturated_hours"] += 1

    by_id = {c.id: c for c in clients}
    result = []
    for client_id, entry in stats_by_client.items():
        if entry["saturated_hours"] < MIN_SATURATED_HOURS:
            continue
        plan = plans[client_id]
        plan_down, _ = _plan_bps(plan)
        upgrade = next((p for p in higher if _plan_bps(p)[0] > plan_down), None)
        result.append({
            "client_id": client_id,
            "name": by_id[client_id].full_name,
            "plan_name": plan.name,
            "plan_down_mbps": round(plan_down / 1_000_000, 1),
            "peak_down_mbps": round(entry["peak_down"] / 1_000_000, 1),
            "saturated_hours": entry["saturated_hours"],
            "active_hours": entry["active_hours"],
            "upgrade_plan": {"name": upgrade.name, "price": float(upgrade.price),
                             "extra": round(float(upgrade.price) - float(plan.price), 2)} if upgrade else None,
        })
    result.sort(key=lambda r: (-r["saturated_hours"], r["name"]))
    return {"ready": True, "clients": result[:LIST_LIMIT], "total": len(result)}


def peak_hours(db: Session, router_id: uuid.UUID, start: datetime, end: datetime, local: ZoneInfo) -> dict:
    """Consumo por día de la semana y hora local (lunes = 0) y el momento de mayor carga."""
    buckets = traffic_rollups.bucket_totals(db, start, end, router_id)
    if buckets is None:
        return {"ready": False}
    cells = [[0] * 24 for _ in range(7)]
    for bucket, total in buckets:
        moment = bucket.astimezone(local)
        cells[moment.weekday()][moment.hour] += total
    flat = [(cells[d][h], d, h) for d in range(7) for h in range(24)]
    top, day, hour = max(flat)
    return {
        "ready": True,
        "cells": cells,
        "peak": {"weekday": day, "hour": hour, "bytes": top} if top > 0 else None,
        "timezone": str(local),
    }


def inactive_clients(clients: list[Client], plans: dict[uuid.UUID, Plan],
                     totals: dict[uuid.UUID, int] | None, start: datetime) -> dict:
    """Clientes activos sin consumo real en el periodo y la mensualidad que representan."""
    grand_total = sum(totals.values()) if totals else 0
    if totals is None or grand_total <= 0:
        # Sin tráfico en todo el router no hay forma de saber quién no usa el servicio.
        return {"reliable": False, "total": 0, "monthly_revenue": 0.0, "clients": []}
    rows = []
    for client in clients:
        created = _aware(client.created_at) if client.created_at else None
        if not client.active or (created and created > start):
            continue
        used = totals.get(client.id, 0)
        if used >= MIN_USEFUL_BYTES:
            continue
        plan = plans.get(client.id)
        rows.append({
            "client_id": client.id, "name": client.full_name,
            "plan_name": plan.name if plan else None,
            "price": float(plan.price) if plan else 0.0, "total_bytes": used,
        })
    rows.sort(key=lambda r: (-r["price"], r["name"]))
    return {
        "reliable": True,
        "total": len(rows),
        "monthly_revenue": round(sum(r["price"] for r in rows), 2),
        "clients": rows[:INACTIVE_LIMIT],
    }


def commercial_stats(db: Session, router_id: uuid.UUID, period: str, now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    start = now - PERIODS[period]
    clients = db.query(Client).filter(Client.router_id == router_id).all()
    plans = _active_plans(db, [c.id for c in clients])
    totals = traffic_rollups.totals_by_client(db, start, now, [c.id for c in clients])
    return {
        "period": period,
        "plan_mix": plan_mix(clients, plans),
        "pressure": plan_pressure(db, clients, plans, start, now),
        "peak_hours": peak_hours(db, router_id, start, now, _local_timezone(db)),
        "inactive": inactive_clients(clients, plans, totals, start),
    }
