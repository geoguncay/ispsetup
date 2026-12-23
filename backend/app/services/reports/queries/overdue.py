"""Reporte de mora."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.invoice import Invoice
from app.models.payment_promise import PaymentPromise
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
from app.schemas.reports import (
    OverdueAgingBucket,
    OverdueClientSummary,
    OverdueInvoicePoint,
    OverdueReport,
)
from app.services.reports.queries._common import AGING_DEFS, _aware, _pct, _resolve_filter_labels


def _aging_bucket_for(days_overdue: int) -> str:
    if days_overdue <= 30:
        return "1_30"
    if days_overdue <= 60:
        return "31_60"
    if days_overdue <= 90:
        return "61_90"
    return "90_plus"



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
    now = datetime.now(UTC)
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
