"""
Reporte de facturación de un cliente: resumen de cuenta, libro de movimientos y serie mensual.

El libro sigue la convención de estado de cuenta: las facturas son cargos y los pagos y ajustes a
favor son abonos; el saldo corrido es lo que el cliente debe (negativo = saldo a favor). Las facturas
y pagos anulados se listan pero no mueven el saldo. Los movimientos internos del saldo a favor
(aplicar crédito a una factura, excedentes, devoluciones por anulación) no son dinero nuevo y no se
listan: el excedente ya está dentro del pago que lo generó. Así el saldo final es siempre
`deuda abierta - saldo a favor`.

Las suspensiones y reactivaciones se listan como eventos (sin importe) para ver la cobranza en contexto.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session, selectinload

from app.models.billing_ledger import ClientCreditMovement, PaymentAllocation
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.invoice import NON_PERIODIC_KINDS, Invoice
from app.models.payment import ClientPayment
from app.models.payment_promise import PaymentPromise
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import (
    advance_period,
    billing_day_for,
    build_invoice_items,
    compute_invoice_amount,
    period_bounds_for,
    resolve_due_date,
)
from app.services.billing_ledger import UNPAID_STATUSES, credit_balance, money

# Ajustes a favor que son dinero nuevo para el cliente (no transferencias internas del saldo).
EXTERNAL_CREDIT_KINDS = ("adjustment", "manual", "credit_note")
CREDIT_DOCUMENTS = {"adjustment": "Saldo a favor", "manual": "Abono a favor", "credit_note": "Nota de crédito"}
AGING_BUCKETS = (("current", None, 0), ("1_30", 1, 30), ("31_60", 31, 60), ("61_90", 61, 90), ("90_plus", 91, None))


def naive(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def effective_status(invoice: Invoice, now: datetime) -> str:
    """Estado mostrado: una factura con saldo ya vencida es "overdue" aunque el worker diario no haya pasado."""
    if invoice.status in UNPAID_STATUSES and naive(invoice.due_date) < now and invoice.balance_due > 0:
        return "overdue"
    return invoice.status


def _invoices(db: Session, client_id) -> list[Invoice]:
    return (
        db.query(Invoice)
        .options(
            selectinload(Invoice.allocations).selectinload(PaymentAllocation.payment),
            selectinload(Invoice.credit_movements),
            selectinload(Invoice.plan),
        )
        .filter(Invoice.client_id == client_id)
        .all()
    )


def _payments(db: Session, client_id) -> list[ClientPayment]:
    return (
        db.query(ClientPayment)
        .options(
            selectinload(ClientPayment.allocations).selectinload(PaymentAllocation.invoice),
            selectinload(ClientPayment.credit_movements),
            selectinload(ClientPayment.user),
        )
        .filter(ClientPayment.client_id == client_id)
        .all()
    )


def _suspensions(db: Session, client_id) -> list[SuspensionLog]:
    return (
        db.query(SuspensionLog)
        .options(selectinload(SuspensionLog.invoice), selectinload(SuspensionLog.user))
        .filter(SuspensionLog.client_id == client_id)
        .all()
    )


def _external_credits(db: Session, client_id) -> list[ClientCreditMovement]:
    return (
        db.query(ClientCreditMovement)
        .filter(ClientCreditMovement.client_id == client_id, ClientCreditMovement.kind.in_(EXTERNAL_CREDIT_KINDS))
        .all()
    )


def _paid_date(invoice: Invoice) -> datetime | None:
    """Fecha en que quedó saldada: `paid_at`, o el último pago aplicado si falta."""
    if invoice.paid_at is not None:
        return naive(invoice.paid_at)
    dates = [naive(a.payment.payment_date) for a in invoice.allocations
             if a.payment is not None and a.payment.status != "cancelled"]
    return max(dates) if dates else None


def _receipt_code(payment_id) -> str:
    return str(payment_id)[:8].upper()


# ── Libro de movimientos ───────────────────────────────────────────────────────────────────────


@dataclass
class LedgerRow:
    id: str
    type: str  # "invoice" | "payment" | "credit" | "event"
    date: datetime
    document: str
    description: str
    charge: float = 0.0
    credit: float = 0.0
    status: str | None = None
    affects_balance: bool = True
    balance_after: float = 0.0
    invoice_id: str | None = None
    payment_id: str | None = None
    detail: dict = field(default_factory=dict)

    @property
    def delta(self) -> float:
        return money(self.charge - self.credit) if self.affects_balance else 0.0


def build_ledger(db: Session, client: Client, now: datetime | None = None) -> list[LedgerRow]:
    """Todos los movimientos del cliente en orden cronológico, con el saldo corrido."""
    now = now or datetime.now()
    rows: list[LedgerRow] = []

    for inv in _invoices(db, client.id):
        status = effective_status(inv, now)
        description = inv.concept or (f"Plan de Internet: {inv.plan.name}" if inv.plan else "Factura")
        rows.append(LedgerRow(
            id=f"invoice:{inv.id}", type="invoice", date=naive(inv.issue_date), document=f"Factura {inv.period}",
            description=description, charge=money(inv.amount), status=status,
            affects_balance=inv.status != "cancelled", invoice_id=str(inv.id),
            detail={
                "period": inv.period, "concept": inv.concept, "issue_date": inv.issue_date,
                "due_date": inv.due_date, "amount_paid": money(inv.amount_paid),
                "balance_due": inv.balance_due, "paid_at": inv.paid_at, "cancel_reason": inv.cancel_reason,
                "items": [
                    {"description": i.description, "kind": i.kind, "amount": money(i.amount),
                     "tax_amount": money(i.tax_amount)}
                    for i in inv.items
                ],
                "payments": [
                    {"payment_id": str(a.payment_id), "amount": money(a.amount),
                     "payment_date": a.payment.payment_date, "method": a.payment.method}
                    for a in inv.allocations if a.payment is not None and a.payment.status != "cancelled"
                ],
                "credit_applied": money(-sum(float(m.amount) for m in inv.credit_movements
                                             if m.kind in ("applied", "unapplied"))),
                "credit_notes": [
                    {"movement_id": str(m.id), "amount": money(m.amount), "description": m.description,
                     "created_at": m.created_at, "voided": m.voided_at is not None}
                    for m in inv.credit_movements if m.kind == "credit_note"
                ],
                "late_fee": money(sum(float(i.amount) for i in inv.items if i.kind == "late_fee")),
            },
        ))

    for pay in _payments(db, client.id):
        allocations = [
            {"invoice_id": str(a.invoice_id), "period": a.invoice.period if a.invoice else None, "amount": money(a.amount)}
            for a in pay.allocations
        ]
        periods = ", ".join(a["period"] for a in allocations if a["period"])
        rows.append(LedgerRow(
            id=f"payment:{pay.id}", type="payment", date=naive(pay.payment_date),
            document=f"Recibo {_receipt_code(pay.id)}",
            description=f"Aplicado a facturas {periods}" if periods else "Abono a cuenta (saldo a favor)",
            credit=money(pay.amount), status=pay.status, affects_balance=pay.status != "cancelled",
            payment_id=str(pay.id),
            detail={
                "method": pay.method, "notes": pay.notes, "user_name": pay.user.name if pay.user else None,
                "allocations": allocations,
                "credit_generated": money(sum(float(m.amount) for m in pay.credit_movements if m.kind == "overpayment")),
            },
        ))

    for mov in _external_credits(db, client.id):
        voided = mov.voided_at is not None
        rows.append(LedgerRow(
            id=f"credit:{mov.id}", type="credit", date=naive(mov.created_at),
            document=CREDIT_DOCUMENTS.get(mov.kind, "Saldo a favor"),
            description=mov.description or "Ajuste a favor",
            charge=money(-mov.amount) if mov.amount < 0 else 0.0,
            credit=money(mov.amount) if mov.amount > 0 else 0.0,
            status="cancelled" if voided else mov.kind, affects_balance=not voided,
            invoice_id=str(mov.invoice_id) if mov.invoice_id else None,
            detail={
                "movement_id": str(mov.id), "kind": mov.kind, "user_name": mov.user.name if mov.user else None,
                "voided_at": mov.voided_at, "voidable": mov.kind in ("manual", "credit_note") and not voided,
                "period": mov.invoice.period if mov.invoice is not None else None,
            },
        ))

    for log in _suspensions(db, client.id):
        period = log.invoice.period if log.invoice is not None else None
        common = {"invoice_id": str(log.invoice_id) if log.invoice_id else None, "affects_balance": False}
        rows.append(LedgerRow(
            id=f"suspension:{log.id}", type="event", date=naive(log.suspended_at), document="Suspensión",
            description=log.reason + (f" · factura {period}" if period and period not in log.reason else ""),
            status="suspended",
            detail={"user_name": log.user.name if log.user else "Sistema (automática)", "period": period,
                    "reactivated_at": log.reactivated_at},
            **common,
        ))
        if log.reactivated_at is not None:
            rows.append(LedgerRow(
                id=f"reactivation:{log.id}", type="event", date=naive(log.reactivated_at), document="Reactivación",
                description="Servicio reactivado", status="reactivated",
                detail={"suspended_at": log.suspended_at, "period": period}, **common,
            ))

    # A igual fecha, el cargo antes que el abono (un pago del mismo día no deja saldo negativo intermedio);
    # los eventos al final, con el saldo ya actualizado.
    type_order = {"invoice": 0, "credit": 1, "payment": 2, "event": 3}
    rows.sort(key=lambda r: (r.date or datetime.min, type_order[r.type]))
    balance = 0.0
    for row in rows:
        balance = money(balance + row.delta)
        row.balance_after = balance
    return rows


def filter_ledger(
    rows: list[LedgerRow], date_from: datetime | None = None, date_to: datetime | None = None,
    types: set[str] | None = None, statuses: set[str] | None = None, q: str | None = None,
) -> tuple[float, list[LedgerRow]]:
    """(saldo inicial antes de `date_from`, filas que cumplen los filtros) sin perder el saldo corrido."""
    opening = 0.0
    out = []
    needle = (q or "").strip().lower()
    for row in rows:
        if date_from and row.date < date_from:
            opening = row.balance_after
            continue
        if date_to and row.date > date_to:
            continue
        if types and row.type not in types:
            continue
        if statuses and row.status not in statuses:
            continue
        if needle and needle not in f"{row.document} {row.description}".lower():
            continue
        out.append(row)
    return opening, out


# ── Resumen de cuenta ──────────────────────────────────────────────────────────────────────────


def _active_plan(db: Session, client: Client):
    states = ("activo",) if client.active else ("activo", "suspendido")
    cp = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado.in_(states))
        .first()
    )
    return cp.plan if cp else None


def billing_stopped(client: Client) -> bool:
    """La generación mensual no factura a este cliente mientras siga suspendido."""
    return not client.active and bool(client.stop_billing_when_suspended)


def next_invoice_projection(db: Session, client: Client, invoices: list[Invoice], now: datetime) -> dict | None:
    """Próxima factura a emitir: primer periodo sin factura desde el mes en curso, con su desglose real.

    Sin proyección si no tiene plan, o si está suspendido con "Detener la facturación si está suspendido"
    (la generación mensual lo salta mientras dure la suspensión)."""
    if billing_stopped(client):
        return None
    plan = _active_plan(db, client)
    if plan is None:
        return None
    cfg = db.query(SystemSettings).first() or SystemSettings()
    billed = {inv.period for inv in invoices if inv.status != "cancelled" and inv.kind not in NON_PERIODIC_KINDS}
    period = now.strftime("%m/%Y")
    while period in billed:
        period = advance_period(period)
    month, year = int(period[:2]), int(period[3:])
    issue_date, _ = period_bounds_for(billing_day_for(client, cfg), year, month)
    issue_date = max(issue_date - timedelta(days=client.invoice_advance_days or 0), now.replace(microsecond=0))
    amount, prorated = compute_invoice_amount(client, plan, cfg, period)
    items = build_invoice_items(client, plan, cfg, period)
    tax = money(sum(float(i.tax_amount) for i in items))
    return {
        "period": period, "issue_date": issue_date, "due_date": resolve_due_date(issue_date, client, cfg),
        "amount": amount, "subtotal": money(amount - tax), "tax": tax, "is_prorated": prorated,
        "plan_name": plan.name,
        "items": [{"description": i.description, "kind": i.kind, "amount": money(i.amount),
                   "tax_amount": money(i.tax_amount), "discount_amount": money(i.discount_amount or 0),
                   "discount_label": i.discount_label} for i in items],
    }


def _promise_dict(promise: PaymentPromise) -> dict:
    return {
        "id": str(promise.id), "promised_date": promise.promised_date,
        "amount": money(promise.amount) if promise.amount is not None else None, "note": promise.note,
        "status": promise.status, "overdue_at_creation": money(promise.overdue_at_creation),
        "created_at": promise.created_at, "resolved_at": promise.resolved_at, "user_name": promise.user_name,
    }


def billing_summary(db: Session, client: Client, now: datetime | None = None, months: int = 12) -> dict:
    now = naive(now or datetime.now())
    window_start = now - timedelta(days=round(months * 30.44))
    invoices = _invoices(db, client.id)
    payments = _payments(db, client.id)
    live_invoices = [i for i in invoices if i.status != "cancelled"]
    completed = [p for p in payments if p.status != "cancelled"]

    open_invoices = [i for i in live_invoices if i.status in UNPAID_STATUSES and i.balance_due > 0]
    aging = {key: 0.0 for key, _, _ in AGING_BUCKETS}
    overdue = []
    for inv in open_invoices:
        is_overdue = naive(inv.due_date) < now
        # Vencida hoy mismo cuenta como 1 día de mora (no "al corriente").
        days = max((now - naive(inv.due_date)).days, 1) if is_overdue else 0
        if is_overdue:
            overdue.append((inv, days))
        for key, low, high in AGING_BUCKETS:
            if (low is None and days <= 0) or (low is not None and days >= low and (high is None or days <= high)):
                aging[key] = money(aging[key] + inv.balance_due)
                break

    open_balance = money(sum(i.balance_due for i in open_invoices))
    overdue_balance = money(sum(i.balance_due for i, _ in overdue))
    credit = credit_balance(db, client.id)

    # Puntualidad: facturas con vencimiento en la ventana que ya se saldaron (o siguen vencidas).
    on_time, late_days, measured = 0, [], 0
    for inv in live_invoices:
        due = naive(inv.due_date)
        if not (window_start <= due <= now):
            continue
        paid_on = _paid_date(inv) if inv.status == "paid" else None
        if inv.status == "paid" and paid_on is None:
            continue  # saldada sin fecha de pago (datos antiguos): no se puede medir
        measured += 1
        # Se toma el día completo del vencimiento.
        limit = due.replace(hour=23, minute=59, second=59)
        if paid_on is not None and paid_on <= limit:
            on_time += 1
        else:
            late_days.append(max(((paid_on or now) - limit).total_seconds() / 86400, 0))

    window_payments = [p for p in completed if naive(p.payment_date) >= window_start]
    window_invoices = [i for i in live_invoices if naive(i.issue_date) >= window_start]
    last_payment = max(completed, key=lambda p: naive(p.payment_date), default=None)
    methods = Counter(p.method for p in completed)
    since = naive(client.billing_start or client.created_at)

    cfg = db.query(SystemSettings).first() or SystemSettings()
    promises = (
        db.query(PaymentPromise).filter(PaymentPromise.client_id == client.id)
        .order_by(PaymentPromise.created_at.desc()).limit(10).all()
    )
    active_promise = next((p for p in promises if p.status == "active"), None)

    suspension = None
    if client.active and cfg.suspension_automatic and open_invoices:
        oldest = min(open_invoices, key=lambda i: naive(i.due_date))
        suspension = {
            "date": naive(oldest.due_date) + timedelta(days=cfg.suspension_delay_days or 0),
            "invoice_id": str(oldest.id), "period": oldest.period, "postponed_by_promise": False,
        }
        # La suspensión automática respeta la promesa vigente hasta el día siguiente a la fecha prometida.
        if active_promise is not None:
            after_promise = datetime.combine(active_promise.promised_date + timedelta(days=1), datetime.min.time())
            if after_promise > suspension["date"]:
                suspension.update(date=after_promise, postponed_by_promise=True)

    total_invoiced = money(sum(float(i.amount) for i in live_invoices))
    return {
        "generated_at": now,
        "account_balance": money(open_balance - credit),  # positivo: debe; negativo: saldo a favor
        "open_balance": open_balance,
        "open_invoices": len(open_invoices),
        "next_due_date": min((i.due_date for i in open_invoices), key=naive, default=None),
        "overdue_balance": overdue_balance,
        "overdue_invoices": len(overdue),
        "oldest_overdue_days": max((d for _, d in overdue), default=0),
        "credit_balance": credit,
        "aging": aging,
        "next_invoice": next_invoice_projection(db, client, invoices, now),
        "billing_stopped": billing_stopped(client),
        "estimated_suspension": suspension,
        "promise": _promise_dict(active_promise) if active_promise else None,
        "promises": [_promise_dict(p) for p in promises],
        "window_months": months,
        "on_time_pct": round(on_time * 100 / measured, 1) if measured else None,
        "invoices_measured": measured,
        "avg_days_late": round(sum(late_days) / len(late_days), 1) if late_days else None,
        "invoiced_in_window": money(sum(float(i.amount) for i in window_invoices)),
        "paid_in_window": money(sum(float(p.amount) for p in window_payments)),
        "payments_in_window": len(window_payments),
        "last_payment": {
            "id": str(last_payment.id), "date": last_payment.payment_date,
            "amount": money(last_payment.amount), "method": last_payment.method,
        } if last_payment else None,
        "preferred_method": methods.most_common(1)[0][0] if methods else None,
        "lifetime_invoiced": total_invoiced,
        "lifetime_paid": money(sum(float(p.amount) for p in completed)),
        "average_invoice": money(total_invoiced / len(live_invoices)) if live_invoices else 0.0,
        "months_as_client": max(int((now - since).days / 30.44), 0) if since else None,
    }


# ── Serie mensual ──────────────────────────────────────────────────────────────────────────────


def _month_starts(now: datetime, months: int) -> list[datetime]:
    year, month = now.year, now.month
    starts = []
    for _ in range(months):
        starts.append(datetime(year, month, 1))
        month -= 1
        if month == 0:
            month, year = 12, year - 1
    return list(reversed(starts))


def billing_monthly(db: Session, client: Client, months: int = 12, now: datetime | None = None) -> list[dict]:
    """Por mes calendario: facturado, cobrado, ajustes a favor y saldo de la cuenta al cierre del mes."""
    now = naive(now or datetime.now())
    rows = build_ledger(db, client, now)
    starts = _month_starts(now, months)
    out = []
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else datetime(
            start.year + (start.month == 12), start.month % 12 + 1, 1
        )
        in_month = [r for r in rows if r.affects_balance and start <= r.date < end]
        before_end = [r for r in rows if r.date < end]
        out.append({
            "month": start.strftime("%Y-%m"),
            "invoiced": money(sum(r.charge for r in in_month if r.type == "invoice")),
            "invoices": sum(1 for r in in_month if r.type == "invoice"),
            "paid": money(sum(r.credit for r in in_month if r.type == "payment")),
            "payments": sum(1 for r in in_month if r.type == "payment"),
            "credits": money(sum(r.credit for r in in_month if r.type == "credit")),
            "balance_end": before_end[-1].balance_after if before_end else 0.0,
        })
    return out
