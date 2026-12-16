"""
Libro contable del cliente: aplicación de pagos a facturas, saldo a favor y estado de cada factura.

Reglas:
- El estado de una factura se deriva de lo aplicado (`amount_paid`) y del vencimiento; nunca se
  asigna a mano fuera de `recompute_invoice` (salvo `cancelled`).
- Un pago se aplica primero a la factura elegida y, si el cliente tiene `auto_apply_payment`, a las
  demás facturas abiertas de la más antigua a la más nueva. Lo que sobra queda como saldo a favor.
- Con `use_auto_credit`, el saldo a favor se aplica solo a las facturas nuevas o abiertas.
- Anular un pago revierte sus aplicaciones y el saldo a favor que generó; si ese saldo ya se usó en
  otra factura, la anulación se rechaza (habría que anular primero esa aplicación).

Las funciones no hacen commit: lo hace quien llama.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.billing_ledger import ClientCreditMovement, InvoiceItem, PaymentAllocation
from app.models.client import Client
from app.models.invoice import Invoice
from app.models.payment import ClientPayment

UNPAID_STATUSES = ("pending", "partial", "overdue")
# Movimientos de crédito que pasan dinero entre el saldo a favor y una factura concreta
# (cuentan como "pagado" de esa factura). `void_refund` también lleva invoice_id, pero es dinero
# que SALE de una factura anulada hacia el saldo: no cuenta como pagado.
_INVOICE_CREDIT_KINDS = ("applied", "unapplied")
_EPS = 0.005


class LedgerError(Exception):
    """Operación contable no permitida; `detail` va tal cual al usuario."""

    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def money(value) -> float:
    return round(float(value or 0), 2)


def _naive_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


# ── Estado de la factura ─────────────────────────────────────────────────────────────────────


def compute_amount_paid(invoice: Invoice) -> float:
    from_payments = sum(
        float(a.amount) for a in invoice.allocations if a.payment is not None and a.payment.status != "cancelled"
    )
    from_credit = -sum(float(m.amount) for m in invoice.credit_movements if m.kind in _INVOICE_CREDIT_KINDS)
    return money(from_payments + from_credit)


def recompute_invoice(invoice: Invoice, now: datetime | None = None) -> Invoice:
    """Actualiza `amount_paid`, `status`, `paid_at` y `overdue_at` según lo aplicado y el vencimiento."""
    now = now or datetime.now()
    invoice.amount_paid = compute_amount_paid(invoice)
    if invoice.status == "cancelled":
        return invoice

    amount = money(invoice.amount)
    paid = money(invoice.amount_paid)
    if paid + _EPS >= amount:
        invoice.status = "paid"
        if invoice.paid_at is None:
            invoice.paid_at = _last_payment_date(invoice) or now
        return invoice

    invoice.paid_at = None
    due = _naive_utc(invoice.due_date)
    if due is not None and due < _naive_utc(now):
        invoice.status = "overdue"
        if invoice.overdue_at is None:
            invoice.overdue_at = now
    elif paid > _EPS:
        invoice.status = "partial"
    else:
        invoice.status = "pending"
    return invoice


def _last_payment_date(invoice: Invoice) -> datetime | None:
    dates = [
        a.payment.payment_date for a in invoice.allocations
        if a.payment is not None and a.payment.status != "cancelled" and a.payment.payment_date
    ]
    return max(dates, key=_naive_utc) if dates else None


def open_invoices(db: Session, client_id, exclude_ids: set | None = None) -> list[Invoice]:
    """Facturas con saldo pendiente, de la que vence antes a la que vence después."""
    db.flush()
    rows = (
        db.query(Invoice)
        .filter(Invoice.client_id == client_id, Invoice.status.in_(UNPAID_STATUSES))
        .order_by(Invoice.due_date.asc(), Invoice.issue_date.asc())
        .all()
    )
    exclude_ids = exclude_ids or set()
    return [inv for inv in rows if inv.id not in exclude_ids and inv.balance_due > _EPS]


# ── Saldo a favor ──────────────────────────────────────────────────────────────────────────────


def credit_balance(db: Session, client_id) -> float:
    db.flush()
    total = (
        db.query(func.coalesce(func.sum(ClientCreditMovement.amount), 0))
        .filter(ClientCreditMovement.client_id == client_id)
        .scalar()
    )
    return money(total)


def add_credit_movement(
    db: Session, client: Client, amount: float, kind: str, description: str | None = None,
    payment: ClientPayment | None = None, invoice: Invoice | None = None, user_id=None,
) -> ClientCreditMovement:
    movement = ClientCreditMovement(
        client=client, amount=money(amount), kind=kind, description=description,
        payment=payment, invoice=invoice, user_id=user_id,
    )
    db.add(movement)
    return movement


def apply_credit(
    db: Session, client: Client, invoices: list[Invoice] | None = None, user_id=None,
) -> float:
    """Aplica el saldo a favor del cliente a `invoices` (por defecto, todas sus facturas abiertas)."""
    available = credit_balance(db, client.id)
    if available <= _EPS:
        return 0.0
    targets = invoices if invoices is not None else open_invoices(db, client.id)
    applied = 0.0
    for invoice in targets:
        if available <= _EPS:
            break
        portion = money(min(available, invoice.balance_due))
        if portion <= _EPS:
            continue
        add_credit_movement(
            db, client, -portion, "applied", f"Saldo a favor aplicado a la factura {invoice.period}",
            invoice=invoice, user_id=user_id,
        )
        recompute_invoice(invoice)
        available = money(available - portion)
        applied = money(applied + portion)
    return applied


def add_credit(
    db: Session, client: Client, amount: float, kind: str, description: str,
    invoice: Invoice | None = None, user_id=None,
) -> ClientCreditMovement:
    """Suma saldo a favor y, si el cliente usa crédito automático, lo aplica a sus facturas abiertas."""
    movement = add_credit_movement(db, client, amount, kind, description, invoice=invoice, user_id=user_id)
    if client.use_auto_credit:
        apply_credit(db, client, user_id=user_id)
    return movement


def on_invoice_created(db: Session, invoice: Invoice, client: Client) -> None:
    """Gancho tras crear una factura: aplica el saldo a favor si el cliente lo tiene activado."""
    db.flush()
    recompute_invoice(invoice)
    if client.use_auto_credit:
        apply_credit(db, client, [invoice])


# ── Pagos ──────────────────────────────────────────────────────────────────────────────────────


def allocate_payment(
    db: Session, payment: ClientPayment, client: Client, target: Invoice | None = None,
) -> tuple[list[PaymentAllocation], float]:
    """
    Reparte `payment` entre facturas y devuelve (aplicaciones, saldo a favor generado).

    Con factura elegida se cubre primero esa; el resto va a las demás facturas abiertas solo si el
    cliente tiene `auto_apply_payment`. Sin factura elegida (abono a cuenta) se recorre la lista de
    facturas abiertas si `auto_apply_payment` está activo; si no, todo queda como saldo a favor.
    """
    targets: list[Invoice] = [target] if target is not None else []
    if client.auto_apply_payment:
        targets += open_invoices(db, client.id, exclude_ids={target.id} if target is not None else None)

    remaining = money(payment.amount)
    allocations: list[PaymentAllocation] = []
    for invoice in targets:
        if remaining <= _EPS:
            break
        portion = money(min(remaining, invoice.balance_due))
        if portion <= _EPS:
            continue
        allocation = PaymentAllocation(payment=payment, invoice=invoice, amount=portion)
        db.add(allocation)
        allocations.append(allocation)
        recompute_invoice(invoice)
        remaining = money(remaining - portion)

    if allocations:
        payment.invoice_id = allocations[0].invoice.id
        payment.invoice = allocations[0].invoice

    if remaining > _EPS:
        add_credit_movement(
            db, client, remaining, "overpayment", "Excedente de pago", payment=payment, user_id=payment.user_id,
        )
    return allocations, remaining


def adopt_legacy_payments(db: Session, invoice: Invoice) -> None:
    """
    Pagos enlazados por `payments.invoice_id` sin ninguna aplicación (datos anteriores al libro
    contable que la migración 0024 no cubrió): se les crea la aplicación con la misma regla que la
    migración. En una factura pagada el primer pago la salda por su monto completo (el sistema
    anterior cerraba la factura con cualquier monto); en las demás se aplica hasta cubrir el saldo.
    """
    legacy = [p for p in invoice.payments if p.status != "cancelled" and not p.allocations]
    if not legacy:
        return
    settled_by_status = invoice.status == "paid" and not any(
        a.payment is not None and a.payment.status != "cancelled" for a in invoice.allocations
    )
    remaining = money(float(invoice.amount) - compute_amount_paid(invoice))
    for index, payment in enumerate(sorted(legacy, key=lambda p: _naive_utc(p.payment_date) or datetime.min)):
        if remaining <= _EPS:
            break
        portion = remaining if (settled_by_status and index == 0) else money(min(float(payment.amount), remaining))
        db.add(PaymentAllocation(payment=payment, invoice=invoice, amount=portion))
        remaining = money(remaining - portion)
    db.flush()


def credit_generated_by(payment: ClientPayment) -> float:
    return money(sum(float(m.amount) for m in payment.credit_movements))


def void_payment(db: Session, payment: ClientPayment, user_id=None) -> list[Invoice]:
    """
    Anula un pago: deja de contar en sus facturas (que se recalculan) y se retira el saldo a favor
    que generó. Devuelve las facturas afectadas.
    """
    if payment.status == "cancelled":
        raise LedgerError("El pago ya está anulado.")

    if payment.invoice is not None:
        adopt_legacy_payments(db, payment.invoice)
    client = payment.client
    generated = credit_generated_by(payment)
    if generated > _EPS:
        if credit_balance(db, client.id) + _EPS < generated:
            raise LedgerError(
                "El saldo a favor que generó este pago ya se aplicó a otras facturas; "
                "anula primero esas facturas o pagos."
            )
        add_credit_movement(
            db, client, -generated, "reversal", "Reverso por anulación de pago", payment=payment, user_id=user_id,
        )

    payment.status = "cancelled"
    affected = []
    for allocation in payment.allocations:
        if allocation.invoice is not None and allocation.invoice not in affected:
            affected.append(allocation.invoice)
    for invoice in affected:
        recompute_invoice(invoice)
    return affected


def void_invoice(db: Session, invoice: Invoice, reason: str | None = None, user_id=None) -> list[ClientPayment]:
    """
    Anula una factura con pagos o saldo aplicado. Los pagos dedicados solo a esta factura se anulan
    (no puede quedar dinero cobrado sobre una factura anulada); la parte de un pago que también cubrió
    otras facturas, y el saldo a favor aplicado, vuelven al saldo a favor del cliente.
    Devuelve los pagos anulados.
    """
    if invoice.status == "cancelled":
        raise LedgerError("La factura ya está anulada.")
    adopt_legacy_payments(db, invoice)
    if compute_amount_paid(invoice) <= _EPS:
        raise LedgerError(
            "Solo se pueden anular facturas con pagos aplicados. Las pendientes o vencidas se editan o se eliminan."
        )

    client = invoice.client
    cancelled: list[ClientPayment] = []
    for allocation in list(invoice.allocations):
        payment = allocation.payment
        if payment is None or payment.status == "cancelled":
            continue
        dedicated = all(a.invoice is invoice for a in payment.allocations)
        if dedicated:
            void_payment(db, payment, user_id=user_id)
            cancelled.append(payment)
        else:
            add_credit_movement(
                db, client, allocation.amount, "void_refund",
                f"Devolución por anulación de la factura {invoice.period}",
                payment=payment, invoice=invoice, user_id=user_id,
            )
            invoice.allocations.remove(allocation)
            db.delete(allocation)

    credit_used = -sum(float(m.amount) for m in invoice.credit_movements if m.kind in _INVOICE_CREDIT_KINDS)
    if credit_used > _EPS:
        add_credit_movement(
            db, client, credit_used, "unapplied", f"Saldo devuelto por anulación de la factura {invoice.period}",
            invoice=invoice, user_id=user_id,
        )

    from app.services.billing_collections import close_credit_notes  # evita import circular

    close_credit_notes(db, invoice, user_id=user_id)
    from app.services.discounts import revert_invoice  # evita import circular

    revert_invoice(db, invoice)
    invoice.status = "cancelled"
    invoice.cancelled_at = datetime.now()
    invoice.cancel_reason = reason
    recompute_invoice(invoice)
    return cancelled


def release_invoice_credit(db: Session, invoice: Invoice, user_id=None) -> float:
    """Devuelve al saldo a favor lo aplicado desde crédito a una factura (antes de eliminarla)."""
    used = money(-sum(float(m.amount) for m in invoice.credit_movements if m.kind in _INVOICE_CREDIT_KINDS))
    if used > _EPS:
        add_credit_movement(
            db, invoice.client, used, "unapplied", f"Saldo devuelto por eliminación de la factura {invoice.period}",
            user_id=user_id,
        )
    from app.services.billing_collections import close_credit_notes  # evita import circular

    close_credit_notes(db, invoice, user_id=user_id)
    return used


def has_payment_allocations(invoice: Invoice) -> bool:
    return bool(invoice.allocations) or bool(invoice.payments)


def overdue_balance(db: Session, client_id, now: datetime | None = None) -> float:
    """Saldo de las facturas ya vencidas del cliente (lo que justifica una suspensión por mora)."""
    now_naive = _naive_utc(now or datetime.now())
    return money(sum(
        inv.balance_due for inv in open_invoices(db, client_id)
        if _naive_utc(inv.due_date) is not None and _naive_utc(inv.due_date) < now_naive
    ))


# ── Líneas de factura ─────────────────────────────────────────────────────────────────────────


def split_tax(total: float, tax_rate: float) -> float:
    """Impuesto contenido en un total con impuesto incluido."""
    rate = float(tax_rate or 0)
    if rate <= 0:
        return 0.0
    return money(float(total) - float(total) / (1 + rate / 100))


def make_item(
    description: str, amount: float, tax_rate: float, kind: str = "manual", position: int = 0,
    quantity: float = 1, **extra,
) -> InvoiceItem:
    amount = money(amount)
    return InvoiceItem(
        description=description[:255], kind=kind, position=position, quantity=quantity,
        unit_price=money(amount / quantity) if quantity else amount, amount=amount,
        tax_rate=float(tax_rate or 0), tax_amount=split_tax(amount, tax_rate), **extra,
    )


def default_description(invoice: Invoice) -> str:
    if invoice.concept:
        return invoice.concept
    if invoice.plan is not None:
        return f"Plan de Internet: {invoice.plan.name}"
    return "Servicio de Internet"


def sync_items_with_amount(invoice: Invoice, tax_rate: float) -> None:
    """
    Garantiza que la suma de las líneas sea `invoice.amount`. Sin líneas crea una con la descripción
    de la factura; con una sola línea la ajusta; con varias, la diferencia va a una línea
    "Ajuste manual" (que se reutiliza si ya existe).
    """
    items = list(invoice.items)
    if not items:
        invoice.items.append(make_item(default_description(invoice), invoice.amount, tax_rate, kind="manual"))
        return
    diff = money(float(invoice.amount) - sum(float(i.amount) for i in items))
    if abs(diff) < _EPS:
        return
    if len(items) == 1:
        item = items[0]
        item.amount = money(invoice.amount)
        item.unit_price = money((float(item.amount) + float(item.discount_amount or 0)) / float(item.quantity or 1))
        item.tax_amount = split_tax(item.amount, item.tax_rate)
        if invoice.concept and item.kind in ("manual", "adjustment"):
            item.description = invoice.concept[:255]
        return
    adjustment = next((i for i in items if i.kind == "adjustment" and i.description == "Ajuste manual"), None)
    if adjustment is None:
        invoice.items.append(make_item("Ajuste manual", diff, tax_rate, kind="adjustment", position=len(items)))
    else:
        adjustment.amount = money(float(adjustment.amount) + diff)
        adjustment.unit_price = adjustment.amount
        adjustment.tax_amount = split_tax(adjustment.amount, adjustment.tax_rate)
