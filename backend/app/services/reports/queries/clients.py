"""Reporte de clientes."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, time

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.client_status import ClientStatus
from app.models.client_termination import ClientTermination
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
from app.models.suspension_log import SuspensionLog
from app.schemas.reports import (
    ClientsByCategory,
    ClientsByLocation,
    ClientsByPlan,
    ClientsMonthPoint,
    ClientsReport,
)
from app.services.reports.queries._common import (
    MEDIUM_LABELS,
    _aware,
    _month_labels_between,
    _pct,
    _period_label,
    _resolve_filter_labels,
)

ACCESS_METHOD_LABELS: dict[str, str] = {
    "pppoe": "PPPoE",
    "static": "IP Estática",
}



# ── Reporte de clientes ───────────────────────────────────────────────────────
def get_clients_report(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    medium: str | None = None,
) -> ClientsReport:
    # Base filtrada de clientes con su router, sitio, estado de conexión y plan activo
    q = (
        db.query(
            Client.id,
            Client.active,
            Client.medium,
            Client.access_method,
            Client.created_at,
            Client.router_id,
            Router.name.label("router_name"),
            Router.site_id,
            Site.name.label("site_name"),
            ClientStatus.online,
            Plan.id.label("plan_id"),
            Plan.name.label("plan_name"),
            Plan.price.label("plan_price"),
        )
        .outerjoin(Router, Client.router_id == Router.id)
        .outerjoin(Site, Router.site_id == Site.id)
        .outerjoin(ClientStatus, ClientStatus.client_id == Client.id)
        .outerjoin(ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo"))
        .outerjoin(Plan, Plan.id == ClientPlan.plan_id)
    )
    if site_id is not None:
        q = q.filter(Router.site_id == site_id)
    if router_id is not None:
        q = q.filter(Client.router_id == router_id)
    if plan_id is not None:
        q = q.filter(ClientPlan.plan_id == plan_id)
    if medium:
        q = q.filter(Client.medium == medium)
    # La base actual: los clientes dados de baja no cuentan como suspendidos (siguen en las bajas del periodo).
    retired_ids = {cid for (cid,) in q.with_entities(Client.id).filter(Client.terminated_at.isnot(None)).all()}
    q = q.filter(Client.terminated_at.is_(None))

    # Deduplicar por cliente por si hubiera más de un ClientPlan activo históricamente
    seen_clients: dict[uuid.UUID, object] = {}
    for row in q.all():
        if row.id not in seen_clients:
            seen_clients[row.id] = row

    client_rows = list(seen_clients.values())
    filtered_client_ids = list(seen_clients.keys()) + list(retired_ids)

    total_clients = len(client_rows)
    active_clients = sum(1 for r in client_rows if r.active)
    suspended_clients = total_clients - active_clients
    online_clients = sum(1 for r in client_rows if r.active and r.online is True)
    offline_clients = active_clients - online_clients

    # Distribuciones actuales
    plan_map: dict[str, dict] = defaultdict(
        lambda: {"plan_id": None, "active": 0, "suspended": 0, "mrr": 0.0}
    )
    site_map: dict[str, dict] = defaultdict(lambda: {"id": None, "active": 0, "suspended": 0})
    router_map: dict[str, dict] = defaultdict(lambda: {"id": None, "active": 0, "suspended": 0})
    medium_counts: dict[str, int] = defaultdict(int)
    access_counts: dict[str, int] = defaultdict(int)
    estimated_mrr = 0.0

    for r in client_rows:
        p_name = r.plan_name or "Sin plan activo"
        plan_map[p_name]["plan_id"] = r.plan_id
        if r.active:
            plan_map[p_name]["active"] += 1
            if r.plan_price is not None:
                price = float(r.plan_price)
                plan_map[p_name]["mrr"] += price
                estimated_mrr += price
        else:
            plan_map[p_name]["suspended"] += 1

        s_name = r.site_name or "Sin sitio"
        site_map[s_name]["id"] = r.site_id
        site_map[s_name]["active" if r.active else "suspended"] += 1

        r_name = r.router_name or "Sin router"
        router_map[r_name]["id"] = r.router_id
        router_map[r_name]["active" if r.active else "suspended"] += 1

        med = r.medium if r.medium in MEDIUM_LABELS else "unspecified"
        medium_counts[med] += 1
        acc = r.access_method or "static"
        access_counts[acc] += 1

    # Eventos mensuales en [date_from, date_to] acotados a los clientes filtrados (si hay filtros)
    has_scope_filters = any(x is not None for x in (site_id, router_id, plan_id, medium))

    buckets: dict[str, dict[str, int]] = {
        label: {
            "new": 0,
            "suspended": 0,
            "auto_suspended": 0,
            "manual_suspended": 0,
            "reactivated": 0,
            "churned": 0,
        }
        for label in _month_labels_between(date_from, date_to)
    }

    def _bucket(lbl: str) -> dict[str, int]:
        return buckets.setdefault(
            lbl,
            {
                "new": 0,
                "suspended": 0,
                "auto_suspended": 0,
                "manual_suspended": 0,
                "reactivated": 0,
                "churned": 0,
            },
        )

    df_aware, dt_aware = _aware(date_from), _aware(date_to)
    for r in client_rows:
        created = _aware(r.created_at)
        if created is not None and df_aware <= created <= dt_aware:
            _bucket(_period_label(created, "month"))["new"] += 1

    if not has_scope_filters or filtered_client_ids:
        susp_q = db.query(SuspensionLog.suspended_at, SuspensionLog.invoice_id).filter(
            SuspensionLog.suspended_at >= date_from, SuspensionLog.suspended_at <= date_to
        )
        react_q = db.query(SuspensionLog.reactivated_at).filter(
            SuspensionLog.reactivated_at.isnot(None),
            SuspensionLog.reactivated_at >= date_from,
            SuspensionLog.reactivated_at <= date_to,
        )
        # Bajas: las del flujo «Dar de baja» (Fase 6). Un plan cancelado por un cambio de plan no es una baja.
        churn_q = db.query(ClientTermination.terminated_at).filter(
            ClientTermination.terminated_at >= date_from.date(),
            ClientTermination.terminated_at <= date_to.date(),
        )
        if has_scope_filters:
            susp_q = susp_q.filter(SuspensionLog.client_id.in_(filtered_client_ids))
            react_q = react_q.filter(SuspensionLog.client_id.in_(filtered_client_ids))
            churn_q = churn_q.filter(ClientTermination.client_id.in_(filtered_client_ids))

        for dt_val, inv_id in susp_q.all():
            b = _bucket(_period_label(dt_val, "month"))
            b["suspended"] += 1
            if inv_id is not None:
                b["auto_suspended"] += 1
            else:
                b["manual_suspended"] += 1

        for (dt_val,) in react_q.all():
            _bucket(_period_label(dt_val, "month"))["reactivated"] += 1

        for (day,) in churn_q.all():
            _bucket(_period_label(datetime.combine(day, time()), "month"))["churned"] += 1

    evolution = [
        ClientsMonthPoint(
            label=label,
            new_clients=v["new"],
            suspended_events=v["suspended"],
            churned_clients=v["churned"],
            reactivated_events=v["reactivated"],
            auto_suspended_events=v["auto_suspended"],
            manual_suspended_events=v["manual_suspended"],
            net_growth=v["new"] - v["churned"],
        )
        for label, v in sorted(buckets.items())
    ]

    new_in_period = sum(p.new_clients for p in evolution)
    churned_in_period = sum(p.churned_clients for p in evolution)
    reactivated_in_period = sum(p.reactivated_events for p in evolution)
    net_growth = new_in_period - churned_in_period
    churn_rate_pct = _pct(churned_in_period, total_clients)
    retention_rate_pct = _pct(active_clients, total_clients)

    by_plan = [
        ClientsByPlan(
            plan_id=v["plan_id"],
            plan_name=name,
            active_clients=v["active"],
            suspended_clients=v["suspended"],
            total_clients=v["active"] + v["suspended"],
            share_pct=_pct(v["active"] + v["suspended"], total_clients),
            mrr=round(v["mrr"], 2),
        )
        for name, v in sorted(
            plan_map.items(), key=lambda kv: (kv[1]["active"] + kv[1]["suspended"], kv[1]["mrr"]), reverse=True
        )
    ]
    by_site = [
        ClientsByLocation(
            id=v["id"],
            name=name,
            active_clients=v["active"],
            suspended_clients=v["suspended"],
            total_clients=v["active"] + v["suspended"],
            share_pct=_pct(v["active"] + v["suspended"], total_clients),
        )
        for name, v in sorted(site_map.items(), key=lambda kv: kv[1]["active"] + kv[1]["suspended"], reverse=True)
    ]
    by_router = [
        ClientsByLocation(
            id=v["id"],
            name=name,
            active_clients=v["active"],
            suspended_clients=v["suspended"],
            total_clients=v["active"] + v["suspended"],
            share_pct=_pct(v["active"] + v["suspended"], total_clients),
        )
        for name, v in sorted(router_map.items(), key=lambda kv: kv[1]["active"] + kv[1]["suspended"], reverse=True)
    ]
    by_medium = [
        ClientsByCategory(
            key=k,
            label=MEDIUM_LABELS.get(k, k),
            count=cnt,
            share_pct=_pct(cnt, total_clients),
        )
        for k, cnt in sorted(medium_counts.items(), key=lambda kv: kv[1], reverse=True)
    ]
    by_access_method = [
        ClientsByCategory(
            key=k,
            label=ACCESS_METHOD_LABELS.get(k, k),
            count=cnt,
            share_pct=_pct(cnt, total_clients),
        )
        for k, cnt in sorted(access_counts.items(), key=lambda kv: kv[1], reverse=True)
    ]

    filters_applied = _resolve_filter_labels(
        db, site_id=site_id, router_id=router_id, plan_id=plan_id, medium=medium
    )

    return ClientsReport(
        date_from=date_from,
        date_to=date_to,
        total_clients=total_clients,
        active_clients=active_clients,
        suspended_clients=suspended_clients,
        online_clients=online_clients,
        offline_clients=offline_clients,
        new_in_period=new_in_period,
        churned_in_period=churned_in_period,
        reactivated_in_period=reactivated_in_period,
        net_growth=net_growth,
        churn_rate_pct=churn_rate_pct,
        retention_rate_pct=retention_rate_pct,
        estimated_mrr=round(estimated_mrr, 2),
        evolution=evolution,
        by_plan=by_plan,
        by_site=by_site,
        by_router=by_router,
        by_medium=by_medium,
        by_access_method=by_access_method,
        filters_applied=filters_applied,
    )
