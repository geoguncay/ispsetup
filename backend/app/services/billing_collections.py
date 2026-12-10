"""
Acciones de cobranza (Fase 5): abonos a favor manuales, notas de crédito, recargo por mora y
promesas de pago.

- **Abono manual**: saldo a favor con motivo (bonificación, compensación). Se aplica solo a las
  facturas si el cliente usa crédito automático.
- **Nota de crédito**: descuento sobre una factura concreta sin tocar su monto. Es saldo a favor que
  nace aplicado a esa factura, así el cargo original queda en el estado de cuenta y el descuento al lado.
- **Anular** un abono manual o una nota de crédito deja su movimiento tachado y crea el reverso.
- **Recargo por mora**: una línea `late_fee` por factura, `late_fee_after_days` después del vencimiento.
- **Promesa de pago**: mientras está activa la suspensión automática no suspende al cliente.

Las funciones no hacen commit: lo hace quien llama.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session

from app.models.billing_ledger import ClientCreditMovement
from app.models.client import Client
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.payment_promise import PaymentPromise
from app.models.system_settings import SystemSettings
from app.services.billing_ledger import (
    UNPAID_STATUSES,
    LedgerError,
    _naive_utc,
    add_credit,
    add_credit_movement,
    credit_balance,
    make_item,
    money,
    open_invoices,
    overdue_balance,
    recompute_invoice,
    sync_items_with_amount,
)

_EPS = 0.005
VOIDABLE_CREDIT_KINDS = ("manual", "credit_note")


# ── Abonos y notas de crédito ──────────────────────────────────────────────────────────────────


def add_manual_credit(db: Session, client: Client, amount: float, description: str, user_id=None) -> ClientCreditMovement:
    if money(amount) <= 0:
        raise LedgerError("El monto debe ser mayor que cero.")
    return add_credit(db, client, money(amount), "manual", description.strip()[:255], user_id=user_id)


def add_credit_note(db: Session, invoice: Invoice, amount: float, reason: str, user_id=None) -> ClientCreditMovement:
    """Descuento sobre una factura abierta: crédito que se aplica en el acto a esa factura."""
    amount = money(amount)
    if invoice.status not in UNPAID_STATUSES:
        raise LedgerError("Solo se emiten notas de crédito sobre facturas con saldo pendiente.")
    if amount <= 0:
        raise LedgerError("El monto debe ser mayor que cero.")
    if amount > money(invoice.balance_due) + _EPS:
        raise LedgerError(f"La nota de crédito no puede superar el saldo de la factura (${invoice.balance_due:,.2f}).")
    client = invoice.client
    note = add_credit_movement(
        db, client, amount, "credit_note", f"Nota de crédito {invoice.period}: {reason.strip()}"[:255],
        invoice=invoice, user_id=user_id,
    )
    add_credit_movement(
        db, client, -amount, "applied", f"Nota de crédito aplicada a la factura {invoice.period}",
        invoice=invoice, user_id=user_id,
    )
    db.flush()
    recompute_invoice(invoice)
    return note


def void_credit(db: Session, movement: ClientCreditMovement, user_id=None) -> None:
    """Anula un abono manual o una nota de crédito."""
    if movement.kind not in VOIDABLE_CREDIT_KINDS:
        raise LedgerError("Solo se anulan abonos manuales y notas de crédito.")
    if movement.voided_at is not None:
        raise LedgerError("El movimiento ya está anulado.")
    amount = money(movement.amount)
    client = movement.client
    invoice = movement.invoice

    if movement.kind == "credit_note" and invoice is not None and invoice.status != "cancelled":
        # La nota vive aplicada a su factura: se devuelve primero y luego se revierte.
        add_credit_movement(db, client, amount, "unapplied",
                            f"Nota de crédito anulada en la factura {invoice.period}", invoice=invoice, user_id=user_id)
    elif credit_balance(db, client.id) + _EPS < amount:
        raise LedgerError(
            "Este abono ya se aplicó a facturas. Anule o elimine primero esas facturas, o registre un cargo."
        )
    add_credit_movement(db, client, -amount, "reversal", f"Anulación: {movement.description or movement.kind}"[:255],
                        invoice=invoice if movement.kind == "credit_note" else None, user_id=user_id)
    movement.voided_at = datetime.now()
    db.flush()
    if invoice is not None:
        recompute_invoice(invoice)


def close_credit_notes(db: Session, invoice: Invoice, user_id=None) -> float:
    """
    Al anular o eliminar una factura, sus notas de crédito no deben volverse saldo a favor: después de
    devolver lo aplicado se revierten. Devuelve el monto revertido.
    """
    total = 0.0
    for note in [m for m in invoice.credit_movements if m.kind == "credit_note" and m.voided_at is None]:
        add_credit_movement(db, invoice.client, -money(note.amount), "reversal",
                            f"Nota de crédito sin efecto: factura {invoice.period} sin cobro", user_id=user_id)
        note.voided_at = datetime.now()
        total = money(total + float(note.amount))
    return total


# ── Recargo por mora ───────────────────────────────────────────────────────────────────────────


def late_fee_for(invoice: Invoice, cfg: SystemSettings) -> float:
    value = float(cfg.late_fee_value or 0)
    if cfg.late_fee_mode == "percent":
        return money(float(invoice.balance_due) * value / 100)
    return money(value)


def apply_late_fees(db: Session, cfg: SystemSettings, now: datetime | None = None) -> list[Invoice]:
    """Agrega el recargo a las facturas con saldo que superaron el plazo. Una sola vez por factura."""
    if not cfg.late_fee_enabled or float(cfg.late_fee_value or 0) <= 0:
        return []
    now = _naive_utc(now or datetime.now())
    limit = now - timedelta(days=cfg.late_fee_after_days or 0)
    charged = []
    for invoice in db.query(Invoice).filter(Invoice.status.in_(UNPAID_STATUSES)).all():
        due = _naive_utc(invoice.due_date)
        if due is None or due > limit or invoice.balance_due <= _EPS:
            continue
        if any(item.kind == "late_fee" for item in invoice.items):
            continue
        fee = late_fee_for(invoice, cfg)
        if fee <= 0:
            continue
        sync_items_with_amount(invoice, 0)  # facturas antiguas sin líneas: primero la línea original
        label = f"{float(cfg.late_fee_value):g} %" if cfg.late_fee_mode == "percent" else "monto fijo"
        invoice.items.append(make_item(
            f"Recargo por mora ({label}, vencida el {due.strftime('%d/%m/%Y')})", fee, 0,
            kind="late_fee", position=len(invoice.items),
        ))
        invoice.amount = money(float(invoice.amount) + fee)
        recompute_invoice(invoice, now)
        charged.append(invoice)
    return charged


# ── Promesas de pago ───────────────────────────────────────────────────────────────────────────


def active_promise(db: Session, client_id) -> PaymentPromise | None:
    return (
        db.query(PaymentPromise)
        .filter(PaymentPromise.client_id == client_id, PaymentPromise.status == "active")
        .order_by(PaymentPromise.created_at.desc())
        .first()
    )


def _paid_since(db: Session, client_id, since: datetime) -> float:
    payments = (
        db.query(ClientPayment)
        .filter(ClientPayment.client_id == client_id, ClientPayment.status != "cancelled")
        .all()
    )
    since = _naive_utc(since)
    return money(sum(float(p.amount) for p in payments if _naive_utc(p.payment_date) >= since))


def create_promise(
    db: Session, client: Client, promised_date: date, cfg: SystemSettings, amount: float | None = None,
    note: str | None = None, user_id=None, today: date | None = None,
) -> PaymentPromise:
    today = today or date.today()
    max_days = cfg.promise_max_days or 0
    if promised_date < today:
        raise LedgerError("La fecha prometida no puede ser anterior a hoy.")
    if promised_date > today + timedelta(days=max_days):
        raise LedgerError(f"La fecha prometida no puede pasar de {max_days} días (Ajustes → Suspensión).")
    if amount is not None and money(amount) <= 0:
        raise LedgerError("El monto prometido debe ser mayor que cero.")
    if active_promise(db, client.id) is not None:
        raise LedgerError("El cliente ya tiene una promesa de pago activa. Cancélela para registrar otra.", 409)
    if sum(inv.balance_due for inv in open_invoices(db, client.id)) <= _EPS:
        raise LedgerError("El cliente no tiene deuda pendiente.")
    overdue = overdue_balance(db, client.id)
    promise = PaymentPromise(
        client_id=client.id, promised_date=promised_date, amount=money(amount) if amount is not None else None,
        note=(note or "").strip()[:255] or None, overdue_at_creation=overdue, user_id=user_id,
    )
    db.add(promise)
    db.flush()
    return promise


def resolve_promises(db: Session, client: Client, now: datetime | None = None) -> PaymentPromise | None:
    """
    Cierra la promesa activa del cliente si corresponde: cumplida al quedar sin deuda vencida o al pagar
    lo prometido; incumplida si pasó la fecha sin eso. Devuelve la promesa resuelta (o None).
    """
    promise = active_promise(db, client.id)
    if promise is None:
        return None
    now = now or datetime.now()
    paid = _paid_since(db, client.id, promise.created_at)
    no_overdue = overdue_balance(db, client.id, now) <= _EPS
    reached = promise.amount is not None and paid + _EPS >= float(promise.amount)
    if no_overdue or reached:
        promise.status = "kept"
    elif promise.promised_date < now.date():
        promise.status = "broken"
    else:
        return None
    promise.resolved_at = now
    return promise


def promise_holds_suspension(db: Session, client: Client, now: datetime | None = None) -> bool:
    """True si una promesa vigente impide suspender hoy (tras resolver las vencidas)."""
    resolve_promises(db, client, now)
    return active_promise(db, client.id) is not None
