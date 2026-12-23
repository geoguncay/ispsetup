"""Reporte de ingresos y detalle por período."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.billing_ledger import PaymentAllocation
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
from app.models.user import User
from app.schemas.reports import (
    RevenueByCollector,
    RevenueByMethod,
    RevenueByPlan,
    RevenueBySite,
    RevenueDailyPoint,
    RevenuePeriodDetail,
    RevenuePeriodPoint,
    RevenueReport,
    RevenueSlice,
)
from app.services.reports.queries._common import (
    METHOD_LABELS,
    _next_month,
    _pct,
    _period_label,
    _resolve_filter_labels,
)

GROUP_BY_VALUES = ("day", "month", "quarter", "year")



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
            start = datetime(int(year_s), int(month_s), int(day_s), tzinfo=UTC)
            return start, start + timedelta(days=1) - timedelta(microseconds=1)
        if group_by == "year":
            year, first_month, months = int(label), 1, 12
        elif group_by == "quarter":
            year_s, q_s = label.split("-Q")
            year, first_month, months = int(year_s), (int(q_s) - 1) * 3 + 1, 3
        else:
            year_s, month_s = label.split("-")
            year, first_month, months = int(year_s), int(month_s), 1
        start = datetime(year, first_month, 1, tzinfo=UTC)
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
        last_day = min(end, datetime.now(UTC)).date()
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
