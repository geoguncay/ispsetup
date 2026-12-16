"""
Descuentos del cliente y cargos pendientes en la factura mensual (Fase 3 de
docs/PLAN_INSTALACION_SERVICIOS.md).

Reglas:
- El descuento va en la misma línea del plan o servicio (`discount_amount`), no como línea negativa.
- Orden: precio pactado → descuento → impuesto. Los montos fijos (`fixed_amount`, `fixed_price`) están en
  los mismos términos que el precio del ítem: si el precio no incluye impuesto, se les suma la tasa.
- Varios descuentos combinables se aplican en orden: precio fijo, montos, porcentajes (y meses gratis). Una
  línea nunca baja de $0.
- El prorrateo de la primera factura se aplica después del descuento.
- Un ciclo se cuenta al emitir la factura (no al pagarla) y se devuelve si la factura se anula o se elimina.
- Solo un descuento activo a la vez, salvo que todos los activos sean combinables (decisión 9).

Las funciones no hacen commit: lo hace quien llama.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from sqlalchemy.orm import Session, object_session

from app.models.client import Client
from app.models.client_discount import ClientCharge, ClientDiscount, ClientDiscountUse
from app.models.client_installation import ClientInstallation
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.promotion import Promotion

_ORDER = {"fixed_price": 0, "fixed_amount": 1, "percent": 2, "free_months": 3}
# Líneas de la factura a las que aplica cada alcance. La instalación llega en la Fase 4.
_SCOPE_KINDS = {
    "plan": {"plan"},
    "services": {"service", "one_time"},
    "installation": {"installation"},
    "all": {"plan", "service", "one_time", "installation"},
}


class DiscountError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def period_key(period: str) -> tuple[int, int]:
    return int(period[3:]), int(period[:2])


def _session(client: Client) -> Session | None:
    session = object_session(client)
    return session if session is not None and client.id is not None else None


def _as_date(value) -> date | None:
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


def applies_in(discount: ClientDiscount, period: str, period_start) -> bool:
    """Si el descuento aplica a la factura de `period` (que empieza en `period_start`)."""
    if discount.status != "active":
        return False
    if period_key(period) < period_key(discount.start_period):
        return False
    if discount.cycles_total is not None and discount.cycles_applied >= discount.cycles_total:
        return False
    if discount.end_date is not None and _as_date(period_start) > discount.end_date:
        return False
    return True


def discounts_for_period(client: Client, period: str, period_start) -> list[ClientDiscount]:
    db = _session(client)
    if db is None:
        return []
    rows = (
        db.query(ClientDiscount)
        .filter(ClientDiscount.client_id == client.id, ClientDiscount.status == "active")
        .order_by(ClientDiscount.created_at.asc())
        .all()
    )
    return [d for d in rows if applies_in(d, period, period_start)]


def pending_charges(client: Client) -> list[ClientCharge]:
    db = _session(client)
    if db is None:
        return []
    return (
        db.query(ClientCharge)
        .filter(ClientCharge.client_id == client.id, ClientCharge.status == "pending")
        .order_by(ClientCharge.created_at.asc())
        .all()
    )


def pending_installations(client: Client) -> list[ClientInstallation]:
    """Instalaciones por facturar: van en la próxima factura mensual (o en la separada, que ya las marca)."""
    db = _session(client)
    if db is None:
        return []
    return (
        db.query(ClientInstallation)
        .filter(ClientInstallation.client_id == client.id, ClientInstallation.status == "pending")
        .order_by(ClientInstallation.created_at.asc())
        .all()
    )


def record_installations(invoice: Invoice, installations: list[ClientInstallation]) -> None:
    if invoice.id is None:
        invoice.id = uuid.uuid4()
    for inst in installations:
        inst.status = "charged"
        inst.invoice_id = invoice.id


def cycle_label(discount: ClientDiscount) -> str:
    if discount.cycles_total:
        return f"{discount.name} ({discount.cycles_applied + 1}/{discount.cycles_total})"
    return discount.name


def matches(discount: ClientDiscount, kind: str) -> bool:
    return kind in _SCOPE_KINDS.get(discount.applies_to, set())


def _in_item_terms(to_amount, value) -> float:
    """Convierte un monto fijo del descuento a los términos de la línea (impuesto incluido)."""
    return float(to_amount(float(value or 0)))


def apply_discounts(lines: list, discounts: list[ClientDiscount]) -> dict:
    """
    Aplica `discounts` sobre `lines` (cada una con `kind`, `full`, `net`, `to_amount` y `labels`) y
    devuelve {discount: monto descontado (antes del prorrateo)} de los que tocaron alguna línea.
    `full` queda intacto; `net` baja. `to_amount(valor)` lleva un monto en términos del ítem a su
    total con impuesto.
    """
    used: dict = {}
    for discount in sorted(discounts, key=lambda d: _ORDER.get(d.discount_type, 9)):
        targets = [line for line in lines if matches(discount, line.kind)]
        if not targets:
            continue
        total = 0.0
        if discount.discount_type == "fixed_amount":
            # Un monto por factura: se reparte en orden (plan primero) hasta agotarlo.
            remaining = _in_item_terms(targets[0].to_amount, discount.value)
            for line in targets:
                take = round(min(line.net, remaining), 2)
                if take > 0:
                    line.net = round(line.net - take, 2)
                    remaining = round(remaining - take, 2)
                    total += take
                    line.labels.append(cycle_label(discount))
        else:
            for line in targets:
                if discount.discount_type == "fixed_price":
                    target = _in_item_terms(line.to_amount, discount.value)
                    new_net = min(line.net, target)
                elif discount.discount_type == "percent":
                    pct = min(max(float(discount.value or 0), 0), 100)
                    new_net = line.net * (1 - pct / 100)
                else:  # free_months
                    new_net = 0.0
                new_net = round(max(new_net, 0.0), 2)
                take = round(line.net - new_net, 2)
                if take > 0:
                    line.net = new_net
                    total += take
                    line.labels.append(cycle_label(discount))
        used[discount] = round(total, 2)
    return used


def record_uses(db: Session, invoice: Invoice, period: str, used: dict) -> None:
    """Cuenta un ciclo de cada descuento aplicado en `invoice` y cierra los que completaron sus ciclos."""
    now = datetime.now(timezone.utc)
    if invoice.id is None:
        invoice.id = uuid.uuid4()
    for discount, amount in used.items():
        discount.cycles_applied = (discount.cycles_applied or 0) + 1
        db.add(ClientDiscountUse(
            discount=discount, invoice_id=invoice.id, period=period,
            cycle_number=discount.cycles_applied, amount=amount,
        ))
        if discount.cycles_total is not None and discount.cycles_applied >= discount.cycles_total:
            discount.status = "finished"
            discount.ended_at = now
            discount.end_reason = "Completó sus ciclos"


def record_charges(invoice: Invoice, charges: list[ClientCharge]) -> None:
    now = datetime.now(timezone.utc)
    if invoice.id is None:
        invoice.id = uuid.uuid4()
    for charge in charges:
        charge.status = "billed"
        charge.invoice_id = invoice.id
        charge.resolved_at = now


def finish_expired(db: Session, client: Client, on) -> None:
    """Cierra los descuentos con fecha de fin ya pasada en `on`."""
    on_date = _as_date(on)
    rows = (
        db.query(ClientDiscount)
        .filter(
            ClientDiscount.client_id == client.id, ClientDiscount.status == "active",
            ClientDiscount.end_date.is_not(None), ClientDiscount.end_date < on_date,
        )
        .all()
    )
    for discount in rows:
        discount.status = "finished"
        discount.ended_at = datetime.now(timezone.utc)
        discount.end_reason = "Llegó su fecha de fin"


def revert_invoice(db: Session, invoice: Invoice) -> None:
    """
    Al anular o eliminar `invoice`: devuelve los ciclos de descuento que consumió (y reabre los que se
    habían cerrado por completarlos) y deja otra vez pendientes sus cargos (reconexión) y la instalación.
    """
    now = datetime.now(timezone.utc)
    uses = (
        db.query(ClientDiscountUse)
        .filter(ClientDiscountUse.invoice_id == invoice.id, ClientDiscountUse.reverted_at.is_(None))
        .all()
    )
    for use in uses:
        use.reverted_at = now
        discount = use.discount
        discount.cycles_applied = max((discount.cycles_applied or 0) - 1, 0)
        if discount.status == "finished" and discount.end_reason == "Completó sus ciclos":
            discount.status = "active"
            discount.ended_at = None
            discount.end_reason = None
    for charge in db.query(ClientCharge).filter(ClientCharge.invoice_id == invoice.id, ClientCharge.status == "billed"):
        charge.status = "pending"
        charge.invoice_id = None
        charge.resolved_at = None
    # La instalación vuelve a quedar por facturar: entra en la próxima factura mensual.
    for inst in db.query(ClientInstallation).filter(
        ClientInstallation.invoice_id == invoice.id, ClientInstallation.status == "charged"
    ):
        inst.status = "pending"
        inst.invoice_id = None


# ── Alta, cancelación y pérdida ─────────────────────────────────────────────────────────────


def active_discounts(db: Session, client_id) -> list[ClientDiscount]:
    return (
        db.query(ClientDiscount)
        .filter(ClientDiscount.client_id == client_id, ClientDiscount.status == "active")
        .all()
    )


def check_stacking(db: Session, client_id, stackable: bool) -> None:
    """Decisión 9: solo un descuento a la vez, salvo que el nuevo y todos los activos sean combinables."""
    current = active_discounts(db, client_id)
    if not current:
        return
    if not stackable:
        raise DiscountError(
            409, f"El cliente ya tiene un descuento activo ({current[0].name}). Cancélalo primero o usa uno combinable."
        )
    blocking = next((d for d in current if not d.stackable), None)
    if blocking is not None:
        raise DiscountError(
            409, f"El descuento activo «{blocking.name}» no se combina con otros. Cancélalo primero."
        )


def from_promotion(promotion: Promotion, client: Client, plan: Plan | None, on: date) -> dict:
    """Condiciones a copiar de `promotion` para el cliente (valida que se pueda contratar hoy)."""
    if not promotion.is_available(on):
        raise DiscountError(400, "La promoción no está disponible: inactiva, fuera de vigencia o sin cupo.")
    plan_ids = [str(pid) for pid in promotion.plan_ids]
    if promotion.applies_to in ("plan", "all") and plan_ids:
        if plan is None or str(plan.id) not in plan_ids:
            raise DiscountError(400, "La promoción no aplica al plan actual del cliente.")
    if promotion.eligibility == "new_clients" and _has_invoices(client):
        raise DiscountError(400, "La promoción es solo para clientes nuevos y este cliente ya tiene facturas.")
    if promotion.eligibility == "existing_clients" and not _has_invoices(client):
        raise DiscountError(400, "La promoción es solo para clientes con facturación previa.")
    return {
        "promotion_id": promotion.id, "source": "promotion", "name": promotion.name,
        "discount_type": promotion.discount_type, "value": promotion.value, "applies_to": promotion.applies_to,
        "plan_ids": plan_ids, "stackable": promotion.stackable, "cycles_total": promotion.duration_months,
        "commitment_months": promotion.commitment_months,
    }


def _has_invoices(client: Client) -> bool:
    db = _session(client)
    if db is None:
        return False
    return db.query(Invoice.id).filter(Invoice.client_id == client.id, Invoice.status != "cancelled").first() is not None


def end_discount(discount: ClientDiscount, status: str, reason: str | None) -> None:
    discount.status = status
    discount.ended_at = datetime.now(timezone.utc)
    discount.end_reason = reason


def discounts_lost_by(db: Session, client_id, new_plan: Plan) -> list[ClientDiscount]:
    """Descuentos activos de promociones restringidas a planes que no incluyen `new_plan`."""
    return [
        d for d in active_discounts(db, client_id)
        if d.plan_ids and d.applies_to in ("plan", "all") and str(new_plan.id) not in {str(p) for p in d.plan_ids}
    ]


def lose_for_plan_change(db: Session, client: Client, new_plan: Plan) -> list[ClientDiscount]:
    """Al cambiar de plan, la promoción que no incluye el plan nuevo se pierde (4.4)."""
    lost = discounts_lost_by(db, client.id, new_plan)
    for discount in lost:
        end_discount(discount, "lost", f"Cambio al plan {new_plan.name}, no incluido en la promoción")
    return lost
