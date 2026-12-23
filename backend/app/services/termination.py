"""
Baja del servicio (sección 8 y Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md).

`preview` calcula lo que pasará sin tocar nada; `terminate` lo aplica:
1. **Periodo en curso** (decisión 3): si ya está facturado no se devuelve nada; si no, se factura solo
   por los días usados hasta la fecha de baja (más los cargos, servicios de pago único e instalaciones que
   seguían pendientes). Con el periodo ya facturado, esos pendientes van en una factura `kind="final"`.
   Un cliente suspendido con «no facturar mientras está suspendido» no paga días.
2. **Cargo por cancelación anticipada**: el del contrato (instalación + promociones con permanencia). Solo
   un administrador lo exonera o cambia, con motivo (decisión 5). Va en una factura
   `kind="early_termination"` con la tasa de IVA de Ajustes (decisión 6).
3. Cliente retirado (`terminated_at`), plan `cancelado`, descuentos `lost`, instalación en permanencia
   `terminated_early` y corte en MikroTik (si no estaba ya cortado por suspensión). Los equipos asignados
   quedan «por retirar» hasta que se quiten del cliente.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from sqlalchemy.orm import Session

from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.client_discount import ClientDiscount
from app.models.client_installation import ClientInstallation
from app.models.client_inventory import ClientInventoryItem
from app.models.client_plan import ClientPlan
from app.models.client_termination import ClientTermination
from app.models.invoice import Invoice, periodic_clause
from app.models.system_settings import SystemSettings
from app.services import discounts
from app.services.billing_cycle import (
    _invoice_lines,
    _set_discount,
    current_period_bounds,
    resolve_due_date,
)
from app.services.billing_ledger import (
    credit_balance,
    make_item,
    money,
    on_invoice_created,
    open_invoices,
)
from app.services.contract import contract_for

REASON_LABELS = {
    "provider_change": "Cambio de proveedor",
    "moving": "Mudanza",
    "bad_service": "Mal servicio",
    "economic": "Económico",
    "other": "Otro",
}


class TerminationError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


@dataclass
class FinalInvoiceDraft:
    """Factura de cierre: días usados del periodo en curso (si no estaba facturado) y pendientes."""
    period: str
    kind: str | None  # None = es la factura del periodo; "final" = el periodo ya estaba facturado
    already_billed: bool
    days_used: int
    days_in_period: int
    items: list = field(default_factory=list)
    used: dict = field(default_factory=dict)
    charges: list = field(default_factory=list)
    installations: list = field(default_factory=list)
    one_time_services: list = field(default_factory=list)

    @property
    def amount(self) -> float:
        return money(sum(float(i.amount) for i in self.items))


def billing_client_plan(db: Session, client: Client) -> ClientPlan | None:
    return (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado.in_(("activo", "suspendido")))
        .order_by(ClientPlan.fecha_inicio.desc())
        .first()
    )


def _as_naive(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=None) if value.tzinfo else value


def final_invoice_draft(db: Session, client: Client, cfg: SystemSettings, at: date) -> FinalInvoiceDraft | None:
    cp = billing_client_plan(db, client)
    if cp is None:
        return None
    plan = cp.plan
    at_dt = datetime.combine(at, time())
    period_start, period_end = current_period_bounds(client, cfg, at_dt)
    period = period_start.strftime("%m/%Y")
    already_billed = db.query(Invoice.id).filter(
        Invoice.client_id == client.id, Invoice.period == period, Invoice.status != "cancelled", periodic_clause(),
    ).first() is not None

    start = _as_naive(client.billing_start or client.created_at) or period_start
    starts_later = start.date() > at
    # Sin servicio consumido: suspendido sin facturar mientras tanto, o la facturación aún no empezaba.
    no_usage = (not client.active and client.stop_billing_when_suspended) or starts_later
    bill_days = not already_billed and not no_usage

    lines, used, charges, installations = _invoice_lines(client, plan, cfg, period)
    days_in_period = max((period_end - period_start).days, 1)
    from_day = max(period_start, start)
    days_used = min(max((at_dt + timedelta(days=1) - from_day).days, 0), days_in_period) if bill_days else 0
    ratio = days_used / days_in_period

    items = []
    for line in lines:
        if line.recurring:
            if not bill_days or days_used == 0:
                continue
            amount, gross = money(line.net * ratio), money(line.full * ratio)
            item = make_item(
                f"{line.description} ({days_used} de {days_in_period} días)", amount, line.rate, kind="proration",
                period_start=from_day, period_end=at_dt + timedelta(days=1), **line.refs,
            )
        else:
            if line.kind == "installation" and line.net == 0 and line.full == 0:
                continue
            amount, gross = line.net, line.full
            item = make_item(line.description, amount, line.rate, kind=line.kind, **line.refs)
        _set_discount(item, gross, line.labels)
        items.append(item)
    for charge in charges:
        items.append(make_item(charge.description, float(charge.amount), float(charge.tax_rate), kind=charge.kind))
    for position, item in enumerate(items):
        item.position = position

    # Los descuentos solo cuentan si se facturan días, y por la parte proporcional.
    used = {d: money(a * ratio) for d, a in used.items()} if bill_days and days_used else {}
    return FinalInvoiceDraft(
        period=period, kind=None if bill_days else "final", already_billed=already_billed,
        days_used=days_used, days_in_period=days_in_period, items=items, used=used, charges=charges,
        installations=installations, one_time_services=[cs for cs in client.custom_services if not cs.recurring],
    )


def _equipment(db: Session, client: Client) -> list[dict]:
    rows = db.query(ClientInventoryItem).filter(ClientInventoryItem.client_id == client.id).all()
    return [
        {"id": r.id, "name": r.inventory_item.name if r.inventory_item else "Equipo", "quantity": r.quantity,
         "serial_number": r.serial_number, "mac": r.mac}
        for r in rows
    ]


def preview(db: Session, client: Client, at: date) -> dict:
    if client.terminated_at is not None:
        raise TerminationError(409, "El cliente ya está dado de baja.")
    cfg = db.query(SystemSettings).first() or SystemSettings()
    contract = contract_for(db, client)
    draft = final_invoice_draft(db, client, cfg, at)
    open_balance = money(sum(i.balance_due for i in open_invoices(db, client.id)))
    return {
        "terminated_at": at,
        "open_balance": open_balance,
        "credit_balance": credit_balance(db, client.id),
        "contract": contract.as_dict(at),
        "early_termination_fee": contract.early_termination_fee(at),
        "early_termination_tax_rate": float(cfg.early_termination_tax_rate or 0),
        "final_invoice": None if draft is None or not draft.items else {
            "period": draft.period, "kind": draft.kind, "already_billed": draft.already_billed,
            "days_used": draft.days_used, "days_in_period": draft.days_in_period, "amount": draft.amount,
            "items": [
                {"description": i.description, "kind": i.kind, "amount": float(i.amount),
                 "discount_amount": float(i.discount_amount or 0)}
                for i in draft.items
            ],
        },
        "period_already_billed": bool(draft and draft.already_billed),
        "equipment": _equipment(db, client),
        "needs_router_cut": client.active,
    }


def _issue(db: Session, client: Client, cfg: SystemSettings, now: datetime, *, period: str, kind: str | None,
           items: list, concept: str | None = None, plan_id=None) -> Invoice:
    invoice = Invoice(
        client_id=client.id, plan_id=plan_id, period=period, amount=money(sum(float(i.amount) for i in items)),
        concept=concept, kind=kind, issue_date=now, due_date=resolve_due_date(now, client, cfg), status="pending",
        items=items,
    )
    db.add(invoice)
    db.flush()
    return invoice


def cut_in_router(client: Client) -> None:
    """Corta el servicio en MikroTik como la suspensión. Lanza la excepción del router si falla."""
    from app.services.router.address_list import suspend_ip_in_firewall
    from app.services.router.pppoe import disconnect_pppoe_session, sync_pppoe_secret_in_router
    from app.services.router.queue import toggle_client_queue

    if client.access_method == "static" and client.static_ip:
        suspend_ip_in_firewall(client.router, client.static_ip.ip, client.full_name)
        toggle_client_queue(client.router, client.static_ip.ip, disabled=True)
    elif client.access_method == "pppoe" and client.pppoe_secret:
        secret = client.pppoe_secret
        sync_pppoe_secret_in_router(
            router=client.router, username=secret.ppp_username, password=decrypt_secret(secret.ppp_password),
            profile_name=secret.profile.name if secret.profile else "default", client_name=client.full_name,
            disabled=True,
        )
        disconnect_pppoe_session(client.router, secret.ppp_username)


def terminate(
    db: Session, client: Client, *, at: date, reason: str, notes: str | None, fee: float | None,
    fee_reason: str | None, user, now: datetime | None = None,
) -> ClientTermination:
    """Aplica la baja. `fee` None = el cargo calculado; otro valor (0 = exonerar) exige `fee_reason`. No hace
    commit ni corta en MikroTik: eso lo hace el llamador (ver `api/client_termination.py`)."""
    if client.terminated_at is not None:
        raise TerminationError(409, "El cliente ya está dado de baja.")
    if reason not in REASON_LABELS:
        raise TerminationError(400, "Motivo de baja no válido.")
    now = now or datetime.now()
    if at > now.date():
        raise TerminationError(400, "La fecha de baja no puede ser futura.")
    cfg = db.query(SystemSettings).first() or SystemSettings()
    contract = contract_for(db, client)
    calculated = contract.early_termination_fee(at)
    fee_reason = (fee_reason or "").strip() or None
    charged = calculated if fee is None else money(fee)
    if abs(charged - calculated) >= 0.005 and not fee_reason:
        raise TerminationError(400, "Indica el motivo para exonerar o cambiar el cargo por cancelación.")

    # 1. Factura de cierre (días usados y pendientes).
    final_invoice = None
    draft = final_invoice_draft(db, client, cfg, at)
    cp = billing_client_plan(db, client)
    if draft is not None and draft.items:
        final_invoice = _issue(
            db, client, cfg, now, period=draft.period, kind=draft.kind, items=draft.items,
            plan_id=cp.plan_id if cp else None,
            concept="Cierre por baja del servicio" if draft.kind == "final" else None,
        )
        discounts.record_uses(db, final_invoice, draft.period, draft.used)
        discounts.record_charges(final_invoice, draft.charges)
        discounts.record_installations(final_invoice, draft.installations)
        for cs in draft.one_time_services:
            client.custom_services.remove(cs)
        on_invoice_created(db, final_invoice, client)
    elif draft is not None:
        # Instalaciones gratis pendientes sin nada que cobrar: quedan registradas como entregadas.
        for inst in draft.installations:
            inst.status = "charged"

    # 2. Cargo por cancelación anticipada.
    penalty_invoice = None
    rate = float(cfg.early_termination_tax_rate or 0)
    fees = [(b, b.fee(at)) for b in contract.benefits if b.fee(at) > 0]
    if charged > 0:
        if fee is None:
            items = [
                make_item(
                    f"Cargo por cancelación anticipada: {'instalación' if b.kind == 'installation' else 'promoción'} "
                    f"«{b.name}»", f_, rate, kind="early_termination",
                )
                for b, f_ in fees
            ]
        else:
            items = [make_item("Cargo por cancelación anticipada (ajustado)", charged, rate, kind="early_termination")]
        for position, item in enumerate(items):
            item.position = position
        penalty_invoice = _issue(
            db, client, cfg, now, period=at.strftime("%m/%Y"), kind="early_termination", items=items,
            concept="Cargo por cancelación anticipada",
        )
        on_invoice_created(db, penalty_invoice, client)

    # 3. Contrato: instalación en permanencia y promociones.
    installation_fee = sum(f_ for b, f_ in fees if b.kind == "installation")
    for inst in db.query(ClientInstallation).filter(ClientInstallation.client_id == client.id):
        if inst.status in ("waived", "terminated_early"):
            continue
        if inst.commitment_months and contract.in_commitment(at) and installation_fee > 0:
            inst.status = "terminated_early"
            inst.termination_fee = money(installation_fee if fee is None else 0)
            inst.termination_invoice_id = penalty_invoice.id if penalty_invoice else None
    for d in db.query(ClientDiscount).filter(ClientDiscount.client_id == client.id, ClientDiscount.status == "active"):
        discounts.end_discount(d, "lost", "Baja del servicio")

    # 4. Cliente retirado.
    open_balance = money(sum(i.balance_due for i in open_invoices(db, client.id)))
    client.active = False
    client.terminated_at = datetime.combine(at, time(12))
    client.termination_reason = reason
    client.scheduled_suspension = None
    client.scheduled_suspension_reason = None
    client.scheduled_reactivation = None
    client.pending_plan_id = None
    client.pending_plan_requested_at = None
    for row in db.query(ClientPlan).filter(
        ClientPlan.cliente_id == client.id, ClientPlan.estado.in_(("activo", "suspendido")),
    ):
        row.estado = "cancelado"
        row.fecha_fin = datetime.combine(at, time(12))

    termination = ClientTermination(
        client_id=client.id, terminated_at=at, reason=reason, notes=(notes or "").strip() or None,
        commitment_end=contract.end if contract.in_commitment(at) else None,
        months_remaining=contract.as_dict(at)["months_remaining"] if contract.in_commitment(at) else 0,
        fee_calculated=calculated, fee_charged=charged,
        fee_reason=fee_reason if abs(charged - calculated) >= 0.005 else None,
        penalty_invoice_id=penalty_invoice.id if penalty_invoice else None,
        final_invoice_id=final_invoice.id if final_invoice else None,
        open_balance=open_balance, created_by_id=getattr(user, "id", None),
        created_by_name=getattr(user, "name", None),
    )
    db.add(termination)
    db.flush()
    return termination
