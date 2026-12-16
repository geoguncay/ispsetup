"""
Consultas de agregación para el módulo de Reportes (Ingresos, Clientes, Consumo y Mora).

Ingresos, clientes y mora se agregan sobre tablas de negocio (pagos, facturas, altas,
suspensiones, promesas). Consumo se agrega en SQL (rollups o `traffic_samples`) para
escalar a millones de muestras sin traer el crudo a memoria.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, time, timedelta, timezone

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.billing_ledger import PaymentAllocation
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.client_status import ClientStatus
from app.models.client_termination import ClientTermination
from app.models.client_status_history import (
    STATE_OFFLINE,
    STATE_ONLINE,
    ClientHealthDaily,
    ClientOutage,
    ClientStatusRollup,
    ClientStatusSample,
)
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.payment_promise import PaymentPromise
from app.models.plan import Plan
from app.models.router import Router
from app.models.router_poll_tick import RouterPollTick
from app.models.router_resource_sample import RouterResourceSample
from app.models.site import Site
from app.models.suspension_log import SuspensionLog
from app.models.traffic_rollup import RES_1D, RES_1H, RES_5M
from app.models.traffic_sample import TrafficSample
from app.models.user import User
from app.schemas.reports import (
    AffectedClientPoint,
    ClientsByCategory,
    ClientsByLocation,
    ClientsByPlan,
    ClientsMonthPoint,
    ClientsReport,
    ConsumptionReport,
    DailyConsumptionPoint,
    HealthLevelBucket,
    NetworkHealthDailyPoint,
    NetworkHealthReport,
    OutageEventPoint,
    OverdueAgingBucket,
    OverdueClientSummary,
    OverdueInvoicePoint,
    OverdueReport,
    PeakHourPoint,
    PlanAveragePoint,
    RevenueByCollector,
    RevenueByMethod,
    RevenueByPlan,
    RevenueBySite,
    RevenueDailyPoint,
    RevenuePeriodDetail,
    RevenuePeriodPoint,
    RevenueReport,
    RevenueSlice,
    RouterConsumptionPoint,
    RouterHealthPoint,
    TopConsumerPoint,
)
from app.services import traffic_rollups

GROUP_BY_VALUES = ("day", "month", "quarter", "year")

METHOD_LABELS: dict[str, str] = {
    "cash": "Efectivo",
    "transfer": "Transferencia",
    "card": "Tarjeta",
    "deposit": "Depósito",
}

MEDIUM_LABELS: dict[str, str] = {
    "fiber": "Fibra óptica",
    "radio": "Radioenlace",
    "unspecified": "Sin especificar",
}

ACCESS_METHOD_LABELS: dict[str, str] = {
    "pppoe": "PPPoE",
    "static": "IP Estática",
}

AGING_DEFS: tuple[tuple[str, str], ...] = (
    ("1_30", "1–30 días"),
    ("31_60", "31–60 días"),
    ("61_90", "61–90 días"),
    ("90_plus", "+90 días"),
)


def _aware(dt: datetime | None) -> datetime | None:
    """SQLite no aplica tz aunque la columna sea DateTime(timezone=True); asume UTC."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _pct(part: float | int, total: float | int) -> float:
    if not total:
        return 0.0
    return round((float(part) / float(total)) * 100.0, 1)


def _period_label(dt: datetime, group_by: str) -> str:
    if group_by == "day":
        return dt.strftime("%Y-%m-%d")
    if group_by == "year":
        return f"{dt.year}"
    if group_by == "quarter":
        quarter = (dt.month - 1) // 3 + 1
        return f"{dt.year}-Q{quarter}"
    return f"{dt.year}-{dt.month:02d}"


def _next_month(dt: datetime) -> datetime:
    if dt.month == 12:
        return dt.replace(year=dt.year + 1, month=1)
    return dt.replace(month=dt.month + 1)


def _month_labels_between(date_from: datetime, date_to: datetime) -> list[str]:
    """Todas las etiquetas 'YYYY-MM' entre date_from y date_to (para no dejar huecos en la evolución)."""
    labels = []
    cursor = date_from.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    end = date_to
    while cursor <= end:
        labels.append(f"{cursor.year}-{cursor.month:02d}")
        cursor = _next_month(cursor)
    return labels


def _resolve_filter_labels(
    db: Session,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
    medium: str | None = None,
    aging_bucket: str | None = None,
    client_status: str | None = None,
    has_promise: bool | None = None,
    search: str | None = None,
    health_level: str | None = None,
) -> dict[str, str]:
    labels: dict[str, str] = {}
    if site_id is not None:
        site = db.get(Site, site_id)
        labels["Sitio"] = site.name if site else str(site_id)
    if router_id is not None:
        router = db.get(Router, router_id)
        labels["Router"] = router.name if router else str(router_id)
    if plan_id is not None:
        plan = db.get(Plan, plan_id)
        labels["Plan"] = plan.name if plan else str(plan_id)
    if method:
        labels["Método"] = METHOD_LABELS.get(method, method)
    if medium:
        labels["Medio"] = MEDIUM_LABELS.get(medium, medium)
    if aging_bucket:
        aging_map = dict(AGING_DEFS)
        labels["Tramo mora"] = aging_map.get(aging_bucket, aging_bucket)
    if client_status:
        labels["Estado cliente"] = "Activos" if client_status == "active" else "Suspendidos"
    if has_promise is not None:
        labels["Promesa de pago"] = "Con promesa activa" if has_promise else "Sin promesa activa"
    if health_level:
        hl_map = {"good": "Buena", "fair": "Regular", "poor": "Crítica", "offline": "Fuera de línea"}
        labels["Salud"] = hl_map.get(health_level, health_level)
    if search and search.strip():
        labels["Búsqueda"] = search.strip()
    return labels


def _aging_bucket_for(days_overdue: int) -> str:
    if days_overdue <= 30:
        return "1_30"
    if days_overdue <= 60:
        return "31_60"
    if days_overdue <= 90:
        return "61_90"
    return "90_plus"


# ── Reporte de ingresos ──────────────────────────────────────────────────────
def _collect_revenue_entries(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
) -> list[dict]:
    """
    Obtiene los pagos completados en [date_from, date_to] con su desglose preciso por plan
    usando `PaymentAllocation` cuando existe (y fallback a `ClientPayment.invoice_id`).
    """
    q = (
        db.query(
            ClientPayment.id,
            ClientPayment.amount,
            ClientPayment.payment_date,
            ClientPayment.method,
            ClientPayment.user_id,
            User.name.label("user_name"),
            Invoice.plan_id.label("fallback_plan_id"),
            Plan.name.label("fallback_plan_name"),
            Router.site_id,
            Site.name.label("site_name"),
        )
        .filter(ClientPayment.status == "completed")
        .filter(ClientPayment.payment_date >= date_from, ClientPayment.payment_date <= date_to)
        .outerjoin(Invoice, ClientPayment.invoice_id == Invoice.id)
        .outerjoin(Plan, Invoice.plan_id == Plan.id)
        .outerjoin(Client, ClientPayment.client_id == Client.id)
        .outerjoin(Router, Client.router_id == Router.id)
        .outerjoin(Site, Router.site_id == Site.id)
        .outerjoin(User, ClientPayment.user_id == User.id)
    )
    if site_id is not None:
        q = q.filter(Router.site_id == site_id)
    if router_id is not None:
        q = q.filter(Client.router_id == router_id)
    if method:
        q = q.filter(ClientPayment.method == method)

    rows = q.all()
    if not rows:
        return []

    payment_ids = [r.id for r in rows]
    alloc_rows = (
        db.query(
            PaymentAllocation.payment_id,
            PaymentAllocation.amount,
            Invoice.plan_id,
            Plan.name.label("plan_name"),
        )
        .join(Invoice, PaymentAllocation.invoice_id == Invoice.id)
        .outerjoin(Plan, Invoice.plan_id == Plan.id)
        .filter(PaymentAllocation.payment_id.in_(payment_ids))
        .all()
    )
    allocs_by_payment: dict[uuid.UUID, list[tuple[uuid.UUID | None, str, float]]] = defaultdict(list)
    for pid, a_amount, a_plan_id, a_plan_name in alloc_rows:
        allocs_by_payment[pid].append(
            (a_plan_id, a_plan_name or "Sin plan / cargo directo", float(a_amount))
        )

    entries: list[dict] = []
    for r in rows:
        p_amount = float(r.amount)
        allocs = allocs_by_payment.get(r.id)
        if allocs:
            slices = list(allocs)
            allocated_total = sum(a for _, _, a in slices)
            remainder = round(p_amount - allocated_total, 2)
            if remainder > 0.005:
                slices.append((None, "Saldo a favor / anticipo", remainder))
        else:
            slices = [(r.fallback_plan_id, r.fallback_plan_name or "Sin plan / cargo directo", p_amount)]

        if plan_id is not None:
            slices = [s for s in slices if s[0] == plan_id]
            if not slices:
                continue
            effective_amount = round(sum(s[2] for s in slices), 2)
        else:
            effective_amount = p_amount

        entries.append(
            {
                "amount": effective_amount,
                "payment_date": r.payment_date,
                "method": r.method or "cash",
                "user_id": r.user_id,
                "user_name": r.user_name or "Sistema / Sin usuario",
                "site_id": r.site_id,
                "site_name": r.site_name or "Sin sitio",
                "plan_slices": slices,
            }
        )
    return entries


def get_revenue_report(
    db: Session,
    group_by: str,
    date_from: datetime,
    date_to: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
    include_comparisons: bool = True,
) -> RevenueReport:
    if group_by not in GROUP_BY_VALUES:
        raise ValueError(f"group_by debe ser uno de {GROUP_BY_VALUES}")

    entries = _collect_revenue_entries(
        db, date_from, date_to, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )

    period_buckets: dict[str, dict[str, float | int]] = defaultdict(
        lambda: {"amount": 0.0, "count": 0, "invoiced": 0.0}
    )
    plan_buckets: dict[str, dict] = defaultdict(lambda: {"plan_id": None, "amount": 0.0, "count": 0})
    site_buckets: dict[str, dict] = defaultdict(lambda: {"site_id": None, "amount": 0.0, "count": 0})
    method_buckets: dict[str, dict] = defaultdict(lambda: {"amount": 0.0, "count": 0})
    collector_buckets: dict[str, dict] = defaultdict(lambda: {"user_id": None, "amount": 0.0, "count": 0})

    total_amount = 0.0
    for e in entries:
        amount = e["amount"]
        total_amount += amount

        label = _period_label(e["payment_date"], group_by)
        period_buckets[label]["amount"] += amount
        period_buckets[label]["count"] += 1

        seen_plans: set[str] = set()
        for p_id, p_name, p_amt in e["plan_slices"]:
            plan_buckets[p_name]["plan_id"] = p_id
            plan_buckets[p_name]["amount"] += p_amt
            if p_name not in seen_plans:
                plan_buckets[p_name]["count"] += 1
                seen_plans.add(p_name)

        site_key = e["site_name"]
        site_buckets[site_key]["site_id"] = e["site_id"]
        site_buckets[site_key]["amount"] += amount
        site_buckets[site_key]["count"] += 1

        m_key = e["method"]
        method_buckets[m_key]["amount"] += amount
        method_buckets[m_key]["count"] += 1

        c_key = e["user_name"]
        collector_buckets[c_key]["user_id"] = e["user_id"]
        collector_buckets[c_key]["amount"] += amount
        collector_buckets[c_key]["count"] += 1

    # Facturado en el mismo período (para Facturado vs. Recaudado)
    inv_q = (
        db.query(Invoice.amount, Invoice.issue_date)
        .join(Client, Invoice.client_id == Client.id)
        .outerjoin(Router, Client.router_id == Router.id)
        .filter(Invoice.status != "cancelled")
        .filter(Invoice.issue_date >= date_from, Invoice.issue_date <= date_to)
    )
    if site_id is not None:
        inv_q = inv_q.filter(Router.site_id == site_id)
    if router_id is not None:
        inv_q = inv_q.filter(Client.router_id == router_id)
    if plan_id is not None:
        inv_q = inv_q.filter(Invoice.plan_id == plan_id)

    total_invoiced = 0.0
    for inv_amount, issue_date in inv_q.all():
        val = float(inv_amount or 0)
        if val <= 0:
            continue
        total_invoiced += val
        inv_label = _period_label(issue_date, group_by)
        period_buckets[inv_label]["invoiced"] += val

    total_amount = round(total_amount, 2)
    total_invoiced = round(total_invoiced, 2)
    total_payments = len(entries)
    collection_rate_pct = _pct(total_amount, total_invoiced) if total_invoiced > 0 else None
    avg_ticket = round(total_amount / total_payments, 2) if total_payments > 0 else 0.0

    # Clientes activos (para ARPU)
    active_clients_q = (
        db.query(func.count(func.distinct(Client.id)))
        .outerjoin(Router, Client.router_id == Router.id)
        .filter(Client.active.is_(True))
    )
    if site_id is not None:
        active_clients_q = active_clients_q.filter(Router.site_id == site_id)
    if router_id is not None:
        active_clients_q = active_clients_q.filter(Client.router_id == router_id)
    if plan_id is not None:
        active_clients_q = active_clients_q.join(
            ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo")
        ).filter(ClientPlan.plan_id == plan_id)
    active_clients_count = int(active_clients_q.scalar() or 0)
    arpu = round(total_amount / active_clients_count, 2) if active_clients_count > 0 else 0.0

    previous_period_amount = 0.0
    growth_pct: float | None = None
    if include_comparisons:
        span = date_to - date_from
        prev_end = date_from - timedelta(microseconds=1)
        prev_start = prev_end - span
        prev_entries = _collect_revenue_entries(
            db, prev_start, prev_end, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
        )
        previous_period_amount = round(sum(e["amount"] for e in prev_entries), 2)
        if previous_period_amount > 0:
            growth_pct = round(((total_amount - previous_period_amount) / previous_period_amount) * 100.0, 1)

    by_period = [
        RevenuePeriodPoint(
            label=label,
            amount=round(v["amount"], 2),
            payments_count=v["count"],
            invoiced_amount=round(v["invoiced"], 2),
        )
        for label, v in sorted(period_buckets.items())
    ]
    by_plan = [
        RevenueByPlan(
            plan_id=v["plan_id"],
            plan_name=name,
            amount=round(v["amount"], 2),
            payments_count=v["count"],
            share_pct=_pct(v["amount"], total_amount),
        )
        for name, v in sorted(plan_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]
    by_site = [
        RevenueBySite(
            site_id=v["site_id"],
            site_name=name,
            amount=round(v["amount"], 2),
            payments_count=v["count"],
            share_pct=_pct(v["amount"], total_amount),
        )
        for name, v in sorted(site_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]
    by_method = [
        RevenueByMethod(
            method=m_key,
            label=METHOD_LABELS.get(m_key, m_key),
            amount=round(v["amount"], 2),
            payments_count=v["count"],
            share_pct=_pct(v["amount"], total_amount),
        )
        for m_key, v in sorted(method_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]
    by_collector = [
        RevenueByCollector(
            user_id=v["user_id"],
            user_name=name,
            amount=round(v["amount"], 2),
            payments_count=v["count"],
            share_pct=_pct(v["amount"], total_amount),
        )
        for name, v in sorted(collector_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]

    filters_applied = _resolve_filter_labels(
        db, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )

    return RevenueReport(
        date_from=date_from,
        date_to=date_to,
        group_by=group_by,
        total_amount=total_amount,
        total_payments=total_payments,
        total_invoiced=total_invoiced,
        collection_rate_pct=collection_rate_pct,
        avg_ticket=avg_ticket,
        arpu=arpu,
        active_clients_count=active_clients_count,
        previous_period_amount=previous_period_amount,
        growth_pct=growth_pct,
        by_period=by_period,
        by_plan=by_plan,
        by_site=by_site,
        by_method=by_method,
        by_collector=by_collector,
        filters_applied=filters_applied,
    )


def _period_bounds(label: str, group_by: str) -> tuple[datetime, datetime]:
    """Límites [inicio, fin] (UTC, inclusivos) del período identificado por su etiqueta."""
    try:
        if group_by == "day":
            year_s, month_s, day_s = label.split("-")
            start = datetime(int(year_s), int(month_s), int(day_s), tzinfo=timezone.utc)
            return start, start + timedelta(days=1) - timedelta(microseconds=1)
        if group_by == "year":
            year, first_month, months = int(label), 1, 12
        elif group_by == "quarter":
            year_s, q_s = label.split("-Q")
            year, first_month, months = int(year_s), (int(q_s) - 1) * 3 + 1, 3
        else:
            year_s, month_s = label.split("-")
            year, first_month, months = int(year_s), int(month_s), 1
        start = datetime(year, first_month, 1, tzinfo=timezone.utc)
    except ValueError as exc:
        raise ValueError(f"Etiqueta de período inválida: {label}") from exc
    end = start
    for _ in range(months):
        end = _next_month(end)
    return start, end - timedelta(microseconds=1)


def _revenue_slice(
    db: Session,
    start: datetime,
    end: datetime,
    group_by: str,
    daily: bool,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
) -> RevenueSlice:
    """Totales, desglose por plan/sitio/método y serie diaria (simple o acumulada)."""
    report = get_revenue_report(
        db,
        group_by,
        start,
        end,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        method=method,
        include_comparisons=False,
    )
    entries = _collect_revenue_entries(
        db, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )
    buckets: dict[str, list] = defaultdict(lambda: [0.0, 0])
    for e in entries:
        key = e["payment_date"].strftime("%Y-%m-%d")
        buckets[key][0] += float(e["amount"])
        buckets[key][1] += 1
    if daily:
        series = [
            RevenueDailyPoint(label=k, amount=round(v[0], 2), payments_count=v[1])
            for k, v in sorted(buckets.items())
        ]
    else:
        last_day = min(end, datetime.now(timezone.utc)).date()
        day, running, count, series = start.date(), 0.0, 0, []
        while day <= last_day:
            key = day.strftime("%Y-%m-%d")
            running += buckets[key][0] if key in buckets else 0.0
            count += buckets[key][1] if key in buckets else 0
            series.append(RevenueDailyPoint(label=key, amount=round(running, 2), payments_count=count))
            day += timedelta(days=1)
    return RevenueSlice(
        date_from=start,
        date_to=end,
        total_amount=report.total_amount,
        total_payments=report.total_payments,
        by_plan=report.by_plan,
        by_site=report.by_site,
        by_method=report.by_method,
        series=series,
    )


def get_revenue_period_detail(
    db: Session,
    label: str,
    group_by: str,
    range_from: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
) -> RevenuePeriodDetail:
    """Detalle de un período: simple (solo ese período) y acumulado (desde range_from hasta su fin)."""
    if group_by not in GROUP_BY_VALUES:
        raise ValueError(f"group_by debe ser uno de {GROUP_BY_VALUES}")
    p_start, p_end = _period_bounds(label, group_by)
    return RevenuePeriodDetail(
        label=label,
        group_by=group_by,
        simple=_revenue_slice(
            db, p_start, p_end, group_by, daily=True,
            site_id=site_id, router_id=router_id, plan_id=plan_id, method=method,
        ),
        accumulated=_revenue_slice(
            db, min(range_from, p_start), p_end, group_by, daily=False,
            site_id=site_id, router_id=router_id, plan_id=plan_id, method=method,
        ),
    )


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
        local_dt = bucket_dt.astimezone(timezone.utc) + offset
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


# ── Reporte de mora ────────────────────────────────────────────────────────────
def get_overdue_report(
    db: Session,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    aging_bucket: str | None = None,
    client_status: str | None = None,
    has_promise: bool | None = None,
    search: str | None = None,
) -> OverdueReport:
    now = datetime.now(timezone.utc)
    q = (
        db.query(Invoice, Client, Plan, Router, Site)
        .join(Client, Invoice.client_id == Client.id)
        .outerjoin(Plan, Invoice.plan_id == Plan.id)
        .outerjoin(Router, Client.router_id == Router.id)
        .outerjoin(Site, Router.site_id == Site.id)
        .filter(Invoice.status.in_(("overdue", "pending", "partial")))
        .order_by(Invoice.due_date.asc())
    )
    if site_id is not None:
        q = q.filter(Router.site_id == site_id)
    if router_id is not None:
        q = q.filter(Client.router_id == router_id)
    if plan_id is not None:
        q = q.filter(Invoice.plan_id == plan_id)
    if client_status == "active":
        q = q.filter(Client.active.is_(True))
    elif client_status == "suspended":
        q = q.filter(Client.active.is_(False))

    raw_rows = q.all()

    # Filtrado efectivo de vencimiento + búsqueda por nombre/cédula
    search_term = search.strip().lower() if search and search.strip() else None
    effective_rows: list[tuple[Invoice, Client, Plan | None, Router | None, Site | None, int]] = []
    candidate_client_ids: set[uuid.UUID] = set()
    for invoice, client, plan, router, site in raw_rows:
        amount = invoice.balance_due
        if amount <= 0:
            continue
        due_date = _aware(invoice.due_date)
        is_overdue = invoice.status == "overdue" or (due_date is not None and due_date < now)
        if not is_overdue:
            continue
        if search_term:
            haystack = f"{client.full_name} {client.cedula or ''} {client.phone or ''}".lower()
            if search_term not in haystack:
                continue
        days_overdue = max((now - due_date).days, 0) if due_date else 0
        effective_rows.append((invoice, client, plan, router, site, days_overdue))
        candidate_client_ids.add(client.id)

    # Cargar promesas de pago relevantes (activa preferida; si no, última incumplida)
    promise_by_client: dict[uuid.UUID, tuple[str, str]] = {}
    if candidate_client_ids:
        promises = (
            db.query(PaymentPromise)
            .filter(
                PaymentPromise.client_id.in_(candidate_client_ids),
                PaymentPromise.status.in_(("active", "broken")),
            )
            .order_by(PaymentPromise.created_at.desc())
            .all()
        )
        for p in promises:
            existing = promise_by_client.get(p.client_id)
            if p.status == "active":
                promise_by_client[p.client_id] = ("active", p.promised_date.isoformat())
            elif existing is None:
                promise_by_client[p.client_id] = ("broken", p.promised_date.isoformat())

    items: list[OverdueInvoicePoint] = []
    client_groups: dict[uuid.UUID, dict] = {}
    aging_acc: dict[str, dict] = {
        key: {"label": lbl, "invoices": 0, "clients": set(), "amount": 0.0}
        for key, lbl in AGING_DEFS
    }

    total_amount = 0.0
    total_days = 0
    for invoice, client, plan, router, site, days_overdue in effective_rows:
        bucket = _aging_bucket_for(days_overdue)
        if aging_bucket and bucket != aging_bucket:
            continue
        promise = promise_by_client.get(client.id)
        p_status = promise[0] if promise else None
        p_date = promise[1] if promise else None
        has_active_promise = p_status == "active"
        if has_promise is True and not has_active_promise:
            continue
        if has_promise is False and has_active_promise:
            continue

        amount = invoice.balance_due
        items.append(
            OverdueInvoicePoint(
                invoice_id=invoice.id,
                client_id=client.id,
                client_name=client.full_name,
                cedula=client.cedula,
                phone=client.phone,
                client_active=bool(client.active),
                plan_name=plan.name if plan else None,
                site_name=site.name if site else None,
                router_name=router.name if router else None,
                period=invoice.period,
                due_date=invoice.due_date,
                days_overdue=days_overdue,
                aging_bucket=bucket,
                amount=amount,
                promise_status=p_status,
                promise_date=p_date,
            )
        )
        total_amount += amount
        total_days += days_overdue

        aging_acc[bucket]["invoices"] += 1
        aging_acc[bucket]["clients"].add(client.id)
        aging_acc[bucket]["amount"] += amount

        grp = client_groups.get(client.id)
        if grp is None:
            client_groups[client.id] = {
                "client_id": client.id,
                "client_name": client.full_name,
                "cedula": client.cedula,
                "phone": client.phone,
                "client_active": bool(client.active),
                "plan_name": plan.name if plan else None,
                "site_name": site.name if site else None,
                "router_name": router.name if router else None,
                "invoices_count": 1,
                "max_days_overdue": days_overdue,
                "oldest_due_date": invoice.due_date,
                "total_amount": amount,
                "promise_status": p_status,
                "promise_date": p_date,
            }
        else:
            grp["invoices_count"] += 1
            grp["total_amount"] += amount
            if days_overdue > grp["max_days_overdue"]:
                grp["max_days_overdue"] = days_overdue
                grp["oldest_due_date"] = invoice.due_date
            if grp["plan_name"] is None and plan is not None:
                grp["plan_name"] = plan.name

    total_amount = round(total_amount, 2)
    by_client = [
        OverdueClientSummary(
            client_id=g["client_id"],
            client_name=g["client_name"],
            cedula=g["cedula"],
            phone=g["phone"],
            client_active=g["client_active"],
            plan_name=g["plan_name"],
            site_name=g["site_name"],
            router_name=g["router_name"],
            invoices_count=g["invoices_count"],
            max_days_overdue=g["max_days_overdue"],
            oldest_due_date=g["oldest_due_date"],
            aging_bucket=_aging_bucket_for(g["max_days_overdue"]),
            total_amount=round(g["total_amount"], 2),
            promise_status=g["promise_status"],
            promise_date=g["promise_date"],
        )
        for g in sorted(
            client_groups.values(),
            key=lambda x: (x["total_amount"], x["max_days_overdue"]),
            reverse=True,
        )
    ]

    aging = [
        OverdueAgingBucket(
            bucket=key,
            label=aging_acc[key]["label"],
            invoices_count=aging_acc[key]["invoices"],
            clients_count=len(aging_acc[key]["clients"]),
            amount=round(aging_acc[key]["amount"], 2),
            share_pct=_pct(aging_acc[key]["amount"], total_amount),
        )
        for key, _ in AGING_DEFS
    ]

    active_clients_count = sum(1 for c in by_client if c.client_active)
    suspended_clients_count = len(by_client) - active_clients_count
    promised_clients = [c for c in by_client if c.promise_status == "active"]
    promised_amount = round(sum(c.total_amount for c in promised_clients), 2)
    avg_days_overdue = round(total_days / len(items), 1) if items else 0.0

    # Base total de clientes en el mismo alcance de sitio/router para tasa de morosidad
    base_q = db.query(func.count(Client.id)).outerjoin(Router, Client.router_id == Router.id)
    if site_id is not None:
        base_q = base_q.filter(Router.site_id == site_id)
    if router_id is not None:
        base_q = base_q.filter(Client.router_id == router_id)
    total_base_clients = int(base_q.scalar() or 0)
    overdue_rate_pct = _pct(len(by_client), total_base_clients)

    filters_applied = _resolve_filter_labels(
        db,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        aging_bucket=aging_bucket,
        client_status=client_status,
        has_promise=has_promise,
        search=search,
    )

    return OverdueReport(
        generated_at=now,
        total_amount=total_amount,
        total_invoices=len(items),
        total_clients=len(by_client),
        avg_days_overdue=avg_days_overdue,
        suspended_clients_count=suspended_clients_count,
        active_clients_count=active_clients_count,
        promised_amount=promised_amount,
        promised_clients_count=len(promised_clients),
        overdue_rate_pct=overdue_rate_pct,
        aging=aging,
        by_client=by_client,
        items=items,
        filters_applied=filters_applied,
    )


# ── Reporte de salud de red y disponibilidad ─────────────────────────────────
HEALTH_LEVEL_DEFS: tuple[tuple[str, str], ...] = (
    ("good", "Buena"),
    ("fair", "Regular"),
    ("poor", "Crítica"),
    ("unknown", "Sin evaluar"),
)


def _presence_hourly_rows(
    db: Session,
    client_ids: list[uuid.UUID],
    date_from: datetime,
    date_to: datetime,
) -> list[tuple[uuid.UUID, datetime, int, int, int, float, int, int, int, float]]:
    """
    Devuelve (client_id, bucket_utc, online, offline, ping_cnt, lat_sum, loss_cnt, loss_sum,
    jitter_cnt, jitter_sum) combinando `client_status_rollups` (1 h / 1 d) y `client_status_samples`
    para el tramo posterior a la marca de agua (o todo el rango si no hay rollups).
    """
    if not client_ids:
        return []

    wm_1h = traffic_rollups.get_watermark(db, "presence_1h")
    wm_1d = traffic_rollups.get_watermark(db, "presence_1d")
    rows: list[tuple[uuid.UUID, datetime, int, int, int, float, int, int, int, float]] = []

    def _append_rollup(res: int, a: datetime, b: datetime) -> None:
        r = ClientStatusRollup
        stmt = (
            select(
                r.client_id,
                r.bucket,
                r.rounds_online,
                r.rounds_offline,
                r.ping_count,
                r.latency_sum,
                r.loss_count,
                r.loss_sum,
                r.jitter_count,
                r.jitter_sum,
            )
            .where(
                r.resolution == res,
                r.bucket >= a,
                r.bucket < b,
                r.client_id.in_(client_ids),
            )
        )
        for cid, bkt, on, off, pc, ls, lc, los, jc, js in db.execute(stmt).all():
            key = cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))
            rows.append((
                key,
                traffic_rollups.aware(traffic_rollups._to_dt(bkt)),
                int(on or 0),
                int(off or 0),
                int(pc or 0),
                float(ls or 0.0),
                int(lc or 0),
                int(los or 0),
                int(jc or 0),
                float(js or 0.0),
            ))

    def _append_raw(a: datetime, b: datetime, inclusive_end: bool) -> None:
        s = ClientStatusSample
        bucket_col = traffic_rollups.bucket_expr(db, s.timestamp, RES_1H)
        upper = s.timestamp <= b if inclusive_end else s.timestamp < b
        stmt = (
            select(
                s.client_id,
                bucket_col,
                func.sum(case((s.state == STATE_ONLINE, 1), else_=0)),
                func.sum(case((s.state == STATE_OFFLINE, 1), else_=0)),
                func.count(s.latency_ms),
                func.coalesce(func.sum(s.latency_ms), 0.0),
                func.count(s.packet_loss),
                func.coalesce(func.sum(s.packet_loss), 0),
                func.count(s.jitter_ms),
                func.coalesce(func.sum(s.jitter_ms), 0.0),
            )
            .where(s.client_id.in_(client_ids), s.timestamp >= a, upper)
            .group_by(s.client_id, bucket_col)
        )
        for cid, bkt, on, off, pc, ls, lc, los, jc, js in db.execute(stmt).all():
            key = cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))
            rows.append((
                key,
                traffic_rollups.aware(traffic_rollups._to_dt(bkt)),
                int(on or 0),
                int(off or 0),
                int(pc or 0),
                float(ls or 0.0),
                int(lc or 0),
                int(los or 0),
                int(jc or 0),
                float(js or 0.0),
            ))

    if wm_1h is None:
        _append_raw(date_from, date_to, inclusive_end=True)
        return rows

    # Si el rango es muy largo (>80 días) y existe rollup diario, usamos diario para lo antiguo
    hourly_cutoff = datetime.now(timezone.utc) - timedelta(days=80)
    cursor = date_from
    if wm_1d is not None and cursor < hourly_cutoff:
        daily_end = min(date_to, wm_1d, hourly_cutoff)
        if cursor < daily_end:
            _append_rollup(RES_1D, cursor, daily_end)
            cursor = daily_end

    rollup_end = min(date_to, wm_1h)
    if cursor < rollup_end:
        _append_rollup(RES_1H, cursor, rollup_end)
        cursor = rollup_end

    if cursor <= date_to:
        _append_raw(cursor, date_to, inclusive_end=True)

    return rows


def get_network_health_report(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    health_level: str | None = None,
    limit: int = 25,
    affected_page: int = 1,
    affected_page_size: int | None = None,
    outages_page: int = 1,
    outages_page_size: int | None = None,
    tz_offset_minutes: int | None = None,
) -> NetworkHealthReport:
    now = datetime.now(timezone.utc)
    effective_offset = (
        tz_offset_minutes if tz_offset_minutes is not None else settings.TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES
    )
    offset_td = timedelta(minutes=effective_offset)

    # 1. Routers en alcance
    r_q = (
        db.query(Router.id, Router.name, Site.name.label("site_name"))
        .outerjoin(Site, Router.site_id == Site.id)
        .filter(Router.active.is_(True))
    )
    if site_id is not None:
        r_q = r_q.filter(Router.site_id == site_id)
    if router_id is not None:
        r_q = r_q.filter(Router.id == router_id)
    router_rows = r_q.order_by(Router.name.asc()).all()
    router_meta = {r.id: (r.name, r.site_name) for r in router_rows}
    router_ids = list(router_meta.keys())

    # 2. Clientes activos en alcance con su estado actual y plan activo
    c_q = (
        db.query(
            Client.id,
            Client.full_name,
            Client.router_id,
            Router.name.label("router_name"),
            Site.name.label("site_name"),
            Plan.name.label("plan_name"),
            ClientStatus.online,
            ClientStatus.offline_since,
            ClientStatus.mac_mismatch,
        )
        .outerjoin(Router, Client.router_id == Router.id)
        .outerjoin(Site, Router.site_id == Site.id)
        .outerjoin(ClientStatus, ClientStatus.client_id == Client.id)
        .outerjoin(ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo"))
        .outerjoin(Plan, Plan.id == ClientPlan.plan_id)
        .filter(Client.active.is_(True))
    )
    if site_id is not None:
        c_q = c_q.filter(Router.site_id == site_id)
    if router_id is not None:
        c_q = c_q.filter(Client.router_id == router_id)
    if plan_id is not None:
        c_q = c_q.filter(ClientPlan.plan_id == plan_id)

    clients_meta: dict[uuid.UUID, object] = {}
    for row in c_q.all():
        if row.id not in clients_meta:
            clients_meta[row.id] = row
            if row.router_id and row.router_id not in router_meta:
                router_meta[row.router_id] = (row.router_name or "Sin router", row.site_name)
                router_ids.append(row.router_id)

    client_ids = list(clients_meta.keys())
    total_active_clients = len(client_ids)
    online_clients = sum(1 for c in clients_meta.values() if c.online is True)
    offline_clients = sum(1 for c in clients_meta.values() if c.online is False)
    mac_mismatch_clients = sum(1 for c in clients_meta.values() if c.mac_mismatch is True)

    router_client_counts: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0])  # [active, online, offline]
    for c in clients_meta.values():
        if c.router_id:
            router_client_counts[c.router_id][0] += 1
            if c.online is True:
                router_client_counts[c.router_id][1] += 1
            elif c.online is False:
                router_client_counts[c.router_id][2] += 1

    # 3. Uptime y respuesta API de routers (`RouterPollTick`)
    day_router_ticks: dict[str, list[int]] = defaultdict(lambda: [0, 0])  # [total, ok]
    router_ticks: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0, 0])  # [total, ok, dur_sum, dur_cnt]
    global_ticks_total = 0
    global_ticks_ok = 0
    global_poll_ms_sum = 0
    global_poll_ms_cnt = 0

    if router_ids:
        t = RouterPollTick
        tick_bucket = traffic_rollups.bucket_expr(db, t.timestamp, RES_1H)
        tick_stmt = (
            select(
                t.router_id,
                tick_bucket,
                func.count(),
                func.sum(case((t.ok.is_(True), 1), else_=0)),
                func.coalesce(func.sum(t.duration_ms), 0),
                func.count(t.duration_ms),
            )
            .where(t.router_id.in_(router_ids), t.timestamp >= date_from, t.timestamp <= date_to)
            .group_by(t.router_id, tick_bucket)
        )
        for rid, bkt, tot, ok_c, d_sum, d_cnt in db.execute(tick_stmt).all():
            r_key = rid if isinstance(rid, uuid.UUID) else uuid.UUID(str(rid))
            tot_i, ok_i, ds_i, dc_i = int(tot or 0), int(ok_c or 0), int(d_sum or 0), int(d_cnt or 0)
            bkt_dt = traffic_rollups.aware(traffic_rollups._to_dt(bkt))
            day_key = (bkt_dt.astimezone(timezone.utc) + offset_td).strftime("%Y-%m-%d")

            day_router_ticks[day_key][0] += tot_i
            day_router_ticks[day_key][1] += ok_i

            rt = router_ticks[r_key]
            rt[0] += tot_i
            rt[1] += ok_i
            rt[2] += ds_i
            rt[3] += dc_i

            global_ticks_total += tot_i
            global_ticks_ok += ok_i
            global_poll_ms_sum += ds_i
            global_poll_ms_cnt += dc_i

    # 4. Recursos de hardware por router (`RouterResourceSample`)
    router_res: dict[uuid.UUID, tuple[float | None, int | None, float | None, float | None]] = {}
    if router_ids:
        rr = RouterResourceSample
        mem_pct_expr = case(
            ((rr.total_memory > 0) & (rr.free_memory.isnot(None)), (rr.total_memory - rr.free_memory) * 100.0 / rr.total_memory),
            else_=None,
        )
        res_stmt = (
            select(
                rr.router_id,
                func.avg(rr.cpu_load),
                func.max(rr.cpu_load),
                func.avg(mem_pct_expr),
                func.max(rr.temperature),
            )
            .where(rr.router_id.in_(router_ids), rr.timestamp >= date_from, rr.timestamp <= date_to)
            .group_by(rr.router_id)
        )
        for rid, avg_cpu, max_cpu, avg_mem, max_temp in db.execute(res_stmt).all():
            r_key = rid if isinstance(rid, uuid.UUID) else uuid.UUID(str(rid))
            router_res[r_key] = (
                round(float(avg_cpu), 1) if avg_cpu is not None else None,
                int(max_cpu) if max_cpu is not None else None,
                round(float(avg_mem), 1) if avg_mem is not None else None,
                round(float(max_temp), 1) if max_temp is not None else None,
            )

    # 5. Presencia y calidad histórica de clientes (disponibilidad, latencia, pérdida, jitter)
    presence_rows = _presence_hourly_rows(db, client_ids, date_from, date_to)
    g_on = g_off = g_ping = g_loss_cnt = g_loss_sum = g_jit_cnt = 0
    g_lat_sum = g_jit_sum = 0.0

    # [on, off, ping, lat_sum, loss_cnt, loss_sum]
    day_presence: dict[str, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])
    router_presence: dict[uuid.UUID, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])
    client_presence: dict[uuid.UUID, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])

    for cid, bkt_dt, on, off, pc, ls, lc, los, jc, js in presence_rows:
        g_on += on
        g_off += off
        g_ping += pc
        g_lat_sum += ls
        g_loss_cnt += lc
        g_loss_sum += los
        g_jit_cnt += jc
        g_jit_sum += js

        day_key = (bkt_dt.astimezone(timezone.utc) + offset_td).strftime("%Y-%m-%d")
        dp = day_presence[day_key]
        dp[0] += on
        dp[1] += off
        dp[2] += pc
        dp[3] += ls
        dp[4] += lc
        dp[5] += los

        cp = client_presence[cid]
        cp[0] += on
        cp[1] += off
        cp[2] += pc
        cp[3] += ls
        cp[4] += lc
        cp[5] += los

        c_meta = clients_meta.get(cid)
        if c_meta and c_meta.router_id:
            rp = router_presence[c_meta.router_id]
            rp[0] += on
            rp[1] += off
            rp[2] += pc
            rp[3] += ls
            rp[4] += lc
            rp[5] += los

    # 6. Cortes (`ClientOutage`)
    day_outages: dict[str, int] = defaultdict(int)
    router_outages: dict[uuid.UUID, int] = defaultdict(int)
    client_outages: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0])  # [count, downtime_seconds]
    outage_events: list[OutageEventPoint] = []
    total_outages = 0
    ongoing_outages = 0
    total_outage_seconds = 0

    if client_ids:
        o_rows = (
            db.query(ClientOutage)
            .filter(
                ClientOutage.client_id.in_(client_ids),
                ClientOutage.started_at <= date_to,
                or_(ClientOutage.ended_at.is_(None), ClientOutage.ended_at >= date_from),
            )
            .all()
        )
        for o in o_rows:
            started = _aware(o.started_at)
            ended = _aware(o.ended_at)
            ongoing = ended is None
            if o.duration_seconds is not None and not ongoing:
                dur = int(o.duration_seconds)
            elif started is not None:
                ref_end = ended if ended is not None else now
                dur = max(int((ref_end - started).total_seconds()), 0)
            else:
                dur = 0

            total_outages += 1
            if ongoing:
                ongoing_outages += 1
            total_outage_seconds += dur

            c_meta = clients_meta.get(o.client_id)
            r_id = o.router_id or (c_meta.router_id if c_meta else None)
            r_name = router_meta.get(r_id, (c_meta.router_name if c_meta else None, None))[0] if r_id else None

            if started is not None:
                day_key = (started.astimezone(timezone.utc) + offset_td).strftime("%Y-%m-%d")
                day_outages[day_key] += 1
            if r_id:
                router_outages[r_id] += 1

            co = client_outages[o.client_id]
            co[0] += 1
            co[1] += dur

            outage_events.append(
                OutageEventPoint(
                    outage_id=o.id,
                    client_id=o.client_id,
                    client_name=c_meta.full_name if c_meta else "Cliente",
                    router_name=r_name,
                    started_at=o.started_at,
                    ended_at=o.ended_at,
                    duration_seconds=dur,
                    end_reason=o.end_reason,
                    ongoing=ongoing,
                )
            )

    outage_events.sort(key=lambda e: (not e.ongoing, -(_aware(e.started_at).timestamp() if e.started_at else 0)))
    recent_outages_total = len(outage_events)
    if outages_page_size is not None:
        o_page = max(1, outages_page)
        o_size = max(1, outages_page_size)
        o_offset = (o_page - 1) * o_size
        recent_outages = outage_events[o_offset : o_offset + o_size]
    else:
        o_page = 1
        o_size = 30
        recent_outages = outage_events[:30]

    # 7. Último puntaje de salud diario por cliente (`ClientHealthDaily`)
    latest_health: dict[uuid.UUID, ClientHealthDaily] = {}
    if client_ids:
        hd = ClientHealthDaily
        sub = (
            select(hd.client_id, func.max(hd.day).label("max_day"))
            .where(hd.client_id.in_(client_ids))
            .group_by(hd.client_id)
            .subquery()
        )
        h_rows = (
            db.query(hd)
            .join(sub, (hd.client_id == sub.c.client_id) & (hd.day == sub.c.max_day))
            .all()
        )
        for h in h_rows:
            latest_health[h.client_id] = h

    level_counts: dict[str, int] = {"good": 0, "fair": 0, "poor": 0, "unknown": 0}
    scores: list[float] = []
    for cid in client_ids:
        h = latest_health.get(cid)
        if h is None:
            level_counts["unknown"] += 1
        else:
            lvl = h.level if h.level in ("good", "fair", "poor") else "unknown"
            level_counts[lvl] += 1
            scores.append(float(h.score))

    avg_health_score = round(sum(scores) / len(scores), 1) if scores else None
    health_distribution = [
        HealthLevelBucket(
            level=lvl,
            label=lbl,
            count=level_counts[lvl],
            share_pct=_pct(level_counts[lvl], total_active_clients),
        )
        for lvl, lbl in HEALTH_LEVEL_DEFS
    ]

    # 8. Tendencia diaria combinada
    all_days = sorted(set(day_presence.keys()) | set(day_router_ticks.keys()) | set(day_outages.keys()))
    daily_trend: list[NetworkHealthDailyPoint] = []
    for day_key in all_days:
        dp = day_presence.get(day_key)
        dr = day_router_ticks.get(day_key)
        c_avail = round((dp[0] / (dp[0] + dp[1])) * 100.0, 2) if dp and (dp[0] + dp[1]) > 0 else None
        r_up = round((dr[1] / dr[0]) * 100.0, 2) if dr and dr[0] > 0 else None
        d_lat = round(dp[3] / dp[2], 1) if dp and dp[2] > 0 else None
        d_loss = round(dp[5] / dp[4], 2) if dp and dp[4] > 0 else None
        daily_trend.append(
            NetworkHealthDailyPoint(
                date=day_key,
                client_availability_pct=c_avail,
                router_uptime_pct=r_up,
                outages_count=day_outages.get(day_key, 0),
                avg_latency_ms=d_lat,
                avg_packet_loss_pct=d_loss,
            )
        )

    # 9. Resumen por router
    by_router: list[RouterHealthPoint] = []
    for rid, (r_name, s_name) in router_meta.items():
        c_act, c_on, c_off = router_client_counts.get(rid, [0, 0, 0])
        rt = router_ticks.get(rid, [0, 0, 0, 0])
        rp = router_presence.get(rid)
        avg_cpu, max_cpu, avg_mem, max_temp = router_res.get(rid, (None, None, None, None))
        r_uptime = round((rt[1] / rt[0]) * 100.0, 2) if rt[0] > 0 else None
        r_poll_ms = round(rt[2] / rt[3], 1) if rt[3] > 0 else None
        r_c_avail = round((rp[0] / (rp[0] + rp[1])) * 100.0, 2) if rp and (rp[0] + rp[1]) > 0 else None
        r_lat = round(rp[3] / rp[2], 1) if rp and rp[2] > 0 else None
        r_loss = round(rp[5] / rp[4], 2) if rp and rp[4] > 0 else None
        by_router.append(
            RouterHealthPoint(
                router_id=rid,
                router_name=r_name,
                site_name=s_name,
                active_clients=c_act,
                online_clients=c_on,
                offline_clients=c_off,
                router_uptime_pct=r_uptime,
                poll_ticks_total=rt[0],
                poll_ticks_failed=rt[0] - rt[1],
                avg_poll_ms=r_poll_ms,
                client_availability_pct=r_c_avail,
                outages_count=router_outages.get(rid, 0),
                avg_latency_ms=r_lat,
                avg_packet_loss_pct=r_loss,
                avg_cpu_pct=avg_cpu,
                max_cpu_pct=max_cpu,
                avg_mem_pct=avg_mem,
                max_temp_c=max_temp,
            )
        )
    by_router.sort(
        key=lambda r: (
            r.router_uptime_pct if r.router_uptime_pct is not None else 101.0,
            r.client_availability_pct if r.client_availability_pct is not None else 101.0,
            -r.outages_count,
            r.router_name,
        )
    )

    # 10. Clientes con mayor afectación / alertas
    affected: list[AffectedClientPoint] = []
    for cid, c in clients_meta.items():
        h = latest_health.get(cid)
        h_level = h.level if h else None
        h_score = round(float(h.score), 1) if h else None
        if health_level == "offline":
            if c.online is not False:
                continue
        elif health_level in ("good", "fair", "poor") and h_level != health_level:
            continue

        cp = client_presence.get(cid)
        c_avail = round((cp[0] / (cp[0] + cp[1])) * 100.0, 2) if cp and (cp[0] + cp[1]) > 0 else None
        c_lat = round(cp[3] / cp[2], 1) if cp and cp[2] > 0 else None
        c_loss = round(cp[5] / cp[4], 2) if cp and cp[4] > 0 else None
        o_cnt, o_sec = client_outages.get(cid, [0, 0])

        off_sec = None
        if c.online is False and c.offline_since is not None:
            off_sec = max(int((now - _aware(c.offline_since)).total_seconds()), 0)

        alerts_list = h.alerts if (h and isinstance(h.alerts, list)) else []
        top_alert = None
        if alerts_list:
            first = alerts_list[0]
            top_alert = first.get("message") if isinstance(first, dict) else str(first)
        elif c.online is False:
            top_alert = "Cliente actualmente fuera de línea"
        elif c.mac_mismatch:
            top_alert = "MAC detectada no coincide con la registrada"

        affected.append(
            AffectedClientPoint(
                client_id=cid,
                client_name=c.full_name,
                plan_name=c.plan_name,
                router_name=c.router_name,
                site_name=c.site_name,
                online=c.online,
                offline_seconds=off_sec,
                mac_mismatch=bool(c.mac_mismatch),
                health_score=h_score,
                health_level=h_level,
                availability_pct=c_avail,
                outages_count=o_cnt,
                downtime_seconds=o_sec,
                avg_latency_ms=c_lat,
                avg_packet_loss_pct=c_loss,
                alert_count=int(h.alert_count) if h else (1 if (c.online is False or c.mac_mismatch) else 0),
                top_alert=top_alert,
            )
        )

    level_rank = {"poor": 0, "fair": 1, "good": 2, None: 3}
    affected.sort(
        key=lambda a: (
            0 if a.online is False else 1,
            level_rank.get(a.health_level, 3),
            -a.alert_count,
            a.health_score if a.health_score is not None else 101.0,
            a.availability_pct if a.availability_pct is not None else 101.0,
            -a.outages_count,
            -a.downtime_seconds,
        )
    )

    client_availability_pct = round((g_on / (g_on + g_off)) * 100.0, 2) if (g_on + g_off) > 0 else None
    router_uptime_pct = round((global_ticks_ok / global_ticks_total) * 100.0, 2) if global_ticks_total > 0 else None
    avg_poll_ms = round(global_poll_ms_sum / global_poll_ms_cnt, 1) if global_poll_ms_cnt > 0 else None
    avg_outage_seconds = int(total_outage_seconds / total_outages) if total_outages > 0 else 0
    avg_latency_ms = round(g_lat_sum / g_ping, 1) if g_ping > 0 else None
    avg_packet_loss_pct = round(g_loss_sum / g_loss_cnt, 2) if g_loss_cnt > 0 else None
    avg_jitter_ms = round(g_jit_sum / g_jit_cnt, 1) if g_jit_cnt > 0 else None

    filters_applied = _resolve_filter_labels(
        db, site_id=site_id, router_id=router_id, plan_id=plan_id, health_level=health_level
    )

    affected_total = len(affected)
    if affected_page_size is not None:
        page = max(1, affected_page)
        page_size = max(1, affected_page_size)
        offset_idx = (page - 1) * page_size
        paged_affected = affected[offset_idx : offset_idx + page_size]
    else:
        page = 1
        page_size = limit
        paged_affected = affected[:limit]

    return NetworkHealthReport(
        date_from=date_from,
        date_to=date_to,
        total_active_clients=total_active_clients,
        online_clients=online_clients,
        offline_clients=offline_clients,
        mac_mismatch_clients=mac_mismatch_clients,
        client_availability_pct=client_availability_pct,
        router_uptime_pct=router_uptime_pct,
        routers_monitored=len(router_meta),
        avg_poll_ms=avg_poll_ms,
        total_outages=total_outages,
        ongoing_outages=ongoing_outages,
        avg_outage_seconds=avg_outage_seconds,
        avg_latency_ms=avg_latency_ms,
        avg_packet_loss_pct=avg_packet_loss_pct,
        avg_jitter_ms=avg_jitter_ms,
        avg_health_score=avg_health_score,
        health_distribution=health_distribution,
        daily_trend=daily_trend,
        by_router=by_router,
        affected_clients=paged_affected,
        affected_clients_total=affected_total,
        affected_page=page,
        affected_page_size=page_size,
        recent_outages=recent_outages,
        recent_outages_total=recent_outages_total,
        outages_page=o_page,
        outages_page_size=o_size,
        filters_applied=filters_applied,
    )
