"""Reporte de consumo."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
from app.models.traffic_rollup import RES_5M
from app.models.traffic_sample import TrafficSample
from app.schemas.reports import (
    ConsumptionReport,
    DailyConsumptionPoint,
    PeakHourPoint,
    PlanAveragePoint,
    RouterConsumptionPoint,
    TopConsumerPoint,
)
from app.services import traffic_rollups
from app.services.reports.queries._common import _pct, _resolve_filter_labels


# ── Reporte de consumo ────────────────────────────────────────────────────────
def _filtered_consumption_client_ids(
    db: Session,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
) -> list[uuid.UUID] | None:
    if site_id is None and router_id is None and plan_id is None:
        return None
    q = db.query(Client.id).outerjoin(Router, Client.router_id == Router.id)
    if site_id is not None:
        q = q.filter(Router.site_id == site_id)
    if router_id is not None:
        q = q.filter(Client.router_id == router_id)
    if plan_id is not None:
        q = q.join(
            ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo")
        ).filter(ClientPlan.plan_id == plan_id)
    return [row[0] for row in q.distinct().all()]



def _build_consumption_report(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    limit: int,
    client_totals: dict[uuid.UUID, tuple[int, int, int]],
    buckets: list[tuple[datetime, int, int]],
    tz_offset_minutes: int,
    filters_applied: dict[str, str],
) -> ConsumptionReport:
    """Construye `ConsumptionReport` a partir de totales por cliente y buckets (común a crudo y rollups)."""
    total_rx = sum(v[0] for v in client_totals.values())
    total_tx = sum(v[1] for v in client_totals.values())
    total_bytes = total_rx + total_tx
    active_consumers = len(client_totals)
    avg_bytes_per_client = int(total_bytes / active_consumers) if active_consumers else 0

    all_client_ids = list(client_totals.keys())
    client_meta: dict[uuid.UUID, tuple[str, uuid.UUID | None, str | None, uuid.UUID | None, str, str | None]] = {}
    if all_client_ids:
        rows = (
            db.query(
                Client.id,
                Client.full_name,
                ClientPlan.plan_id,
                Plan.name.label("plan_name"),
                Client.router_id,
                Router.name.label("router_name"),
                Site.name.label("site_name"),
            )
            .outerjoin(ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo"))
            .outerjoin(Plan, Plan.id == ClientPlan.plan_id)
            .outerjoin(Router, Client.router_id == Router.id)
            .outerjoin(Site, Router.site_id == Site.id)
            .filter(Client.id.in_(all_client_ids))
            .all()
        )
        for cid, full_name, p_id, p_name, r_id, r_name, s_name in rows:
            if cid not in client_meta:
                client_meta[cid] = (full_name, p_id, p_name, r_id, r_name or "Sin router", s_name)

    sorted_clients = sorted(
        client_totals.items(), key=lambda kv: kv[1][0] + kv[1][1], reverse=True
    )
    top_consumers = []
    for cid, (rx, tx, peak_bps) in sorted_clients[:limit]:
        tot = rx + tx
        meta = client_meta.get(cid)
        top_consumers.append(
            TopConsumerPoint(
                client_id=cid,
                client_name=meta[0] if meta else "Cliente eliminado",
                plan_name=meta[2] if meta else None,
                router_name=meta[4] if meta else None,
                rx_bytes=rx,
                tx_bytes=tx,
                total_bytes=tot,
                share_pct=_pct(tot, total_bytes),
                peak_rate_bps=peak_bps,
            )
        )

    # Promedio por plan
    plan_agg: dict[uuid.UUID, list] = {}  # plan_id -> [plan_name, rx, tx, clients_count]
    router_agg: dict[str, dict] = defaultdict(
        lambda: {"router_id": None, "site_name": None, "rx": 0, "tx": 0, "clients": 0}
    )
    for cid, (rx, tx, _) in client_totals.items():
        meta = client_meta.get(cid)
        if meta:
            _, p_id, p_name, r_id, r_name, s_name = meta
            if p_id is not None and p_name is not None:
                entry = plan_agg.setdefault(p_id, [p_name, 0, 0, 0])
                entry[1] += rx
                entry[2] += tx
                entry[3] += 1
            r_entry = router_agg[r_name]
            r_entry["router_id"] = r_id
            r_entry["site_name"] = s_name
            r_entry["rx"] += rx
            r_entry["tx"] += tx
            r_entry["clients"] += 1

    by_plan = [
        PlanAveragePoint(
            plan_id=p_id,
            plan_name=p_name,
            avg_bytes_per_client=int((rx + tx) / count) if count else 0,
            clients_count=count,
            total_bytes=rx + tx,
            rx_bytes=rx,
            tx_bytes=tx,
            share_pct=_pct(rx + tx, total_bytes),
        )
        for p_id, (p_name, rx, tx, count) in plan_agg.items()
    ]
    by_plan.sort(key=lambda p: p.avg_bytes_per_client, reverse=True)

    by_router = [
        RouterConsumptionPoint(
            router_id=v["router_id"],
            router_name=r_name,
            site_name=v["site_name"],
            rx_bytes=v["rx"],
            tx_bytes=v["tx"],
            total_bytes=v["rx"] + v["tx"],
            clients_count=v["clients"],
            share_pct=_pct(v["rx"] + v["tx"], total_bytes),
        )
        for r_name, v in sorted(
            router_agg.items(), key=lambda kv: kv[1]["rx"] + kv[1]["tx"], reverse=True
        )
    ]

    # Horas pico y tendencia diaria en hora local (offset)
    offset = timedelta(minutes=tz_offset_minutes)
    hour_agg: dict[int, list[int]] = defaultdict(lambda: [0, 0])
    day_agg: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for bucket_dt, rx, tx in buckets:
        local_dt = bucket_dt.astimezone(UTC) + offset
        hour_agg[local_dt.hour][0] += rx
        hour_agg[local_dt.hour][1] += tx
        day_key = local_dt.strftime("%Y-%m-%d")
        day_agg[day_key][0] += rx
        day_agg[day_key][1] += tx

    peak_hours = [
        PeakHourPoint(hour=h, total_bytes=rx + tx, rx_bytes=rx, tx_bytes=tx)
        for h, (rx, tx) in sorted(hour_agg.items(), key=lambda item: item[1][0] + item[1][1], reverse=True)
    ]
    peak_hour = peak_hours[0].hour if peak_hours else None

    daily_trend = [
        DailyConsumptionPoint(date=day, rx_bytes=rx, tx_bytes=tx, total_bytes=rx + tx)
        for day, (rx, tx) in sorted(day_agg.items())
    ]

    return ConsumptionReport(
        date_from=date_from,
        date_to=date_to,
        total_bytes=total_bytes,
        total_rx_bytes=total_rx,
        total_tx_bytes=total_tx,
        active_consumers=active_consumers,
        avg_bytes_per_client=avg_bytes_per_client,
        peak_hour=peak_hour,
        top_consumers=top_consumers,
        by_plan=by_plan,
        by_router=by_router,
        peak_hours=peak_hours,
        daily_trend=daily_trend,
        filters_applied=filters_applied,
    )



def get_consumption_report(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    limit: int = 10,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    tz_offset_minutes: int | None = None,
) -> ConsumptionReport:
    effective_offset = (
        tz_offset_minutes if tz_offset_minutes is not None else settings.TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES
    )
    filters_applied = _resolve_filter_labels(db, site_id=site_id, router_id=router_id, plan_id=plan_id)
    filtered_ids = _filtered_consumption_client_ids(db, site_id=site_id, router_id=router_id, plan_id=plan_id)

    if filtered_ids is not None and len(filtered_ids) == 0:
        return _build_consumption_report(
            db, date_from, date_to, limit, {}, [], effective_offset, filters_applied
        )

    if settings.TRAFFIC_ROLLUP_READS:
        client_totals = traffic_rollups.detailed_totals_by_client(
            db, date_from, date_to, client_ids=filtered_ids
        )
        # Si filtramos solo por router_id (sin site/plan), podemos leer TrafficRouterRollup directo
        buckets = traffic_rollups.detailed_bucket_totals(
            db,
            date_from,
            date_to,
            router_id=router_id if (site_id is None and plan_id is None) else None,
            client_ids=filtered_ids if (site_id is not None or plan_id is not None) else None,
        )
        if client_totals is not None and buckets is not None:
            return _build_consumption_report(
                db, date_from, date_to, limit, client_totals, buckets, effective_offset, filters_applied
            )

    # Ruta desde crudo (`traffic_samples`)
    ts = TrafficSample
    client_stmt = (
        select(
            ts.client_id,
            func.sum(ts.rx_delta_bytes),
            func.sum(ts.tx_delta_bytes),
            func.max(ts.rx_rate),
            func.max(ts.tx_rate),
        )
        .where(ts.client_id.is_not(None), ts.timestamp >= date_from, ts.timestamp <= date_to)
        .group_by(ts.client_id)
    )
    if filtered_ids is not None:
        client_stmt = client_stmt.where(ts.client_id.in_(filtered_ids))

    client_totals = {}
    for cid, rx, tx, rx_max, tx_max in db.execute(client_stmt).all():
        key = cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))
        client_totals[key] = (int(rx or 0), int(tx or 0), max(int(rx_max or 0), int(tx_max or 0)))

    bucket_col = traffic_rollups.bucket_expr(db, ts.timestamp, RES_5M)
    bucket_stmt = (
        select(bucket_col, func.sum(ts.rx_delta_bytes), func.sum(ts.tx_delta_bytes))
        .where(ts.client_id.is_not(None), ts.timestamp >= date_from, ts.timestamp <= date_to)
        .group_by(bucket_col)
    )
    if filtered_ids is not None:
        bucket_stmt = bucket_stmt.where(ts.client_id.in_(filtered_ids))

    buckets = [
        (traffic_rollups.aware(traffic_rollups._to_dt(b_val)), int(rx or 0), int(tx or 0))
        for b_val, rx, tx in db.execute(bucket_stmt).all()
    ]

    return _build_consumption_report(
        db, date_from, date_to, limit, client_totals, buckets, effective_offset, filters_applied
    )
