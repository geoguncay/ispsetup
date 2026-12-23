"""
Instalación del cliente en el alta (5.2 y 5.4 de docs/PLAN_INSTALACION_SERVICIOS.md).

- Pagada, `first_invoice`: queda pendiente y entra como línea `installation` en su primera factura mensual,
  sin prorrateo.
- Pagada, `separate_invoice`: se emite al guardar el cliente una factura solo de instalación
  (`Invoice.kind = "installation"`, no ocupa el periodo).
- Gratis con permanencia: siempre en la primera factura, con el precio de referencia y 100 % de descuento.

El monto cobrado se puede ajustar en el alta con motivo obligatorio (decisión 5: también el técnico). Los
montos se guardan con impuesto incluido.
"""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_installation import ClientInstallation
from app.models.installation_type import InstallationType
from app.models.invoice import Invoice
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import (
    _set_discount,
    effective_price,
    installation_line,
    rate_for,
    resolve_due_date,
)
from app.services.billing_ledger import make_item, money, on_invoice_created


class InstallationError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def build_installation(
    itype: InstallationType, cfg: SystemSettings, *, charged_amount: float | None = None,
    charge_mode: str = "first_invoice", installed_at: date | None = None, reason: str | None = None,
    notes: str | None = None, user=None,
) -> ClientInstallation:
    """Copia las condiciones de `itype`. `charged_amount` está en los mismos términos que el precio del
    catálogo (con o sin impuesto); sin él se cobra el precio de lista (o nada, si es gratis)."""
    if not itype.active:
        raise InstallationError(400, f"El tipo de instalación «{itype.name}» está inactivo.")
    rate = rate_for(itype, cfg.fiscal_tax_rate)
    mode = "included" if itype.price_includes_tax else "excluded"
    list_price = effective_price(itype.price, rate, mode)
    reason = (reason or "").strip() or None

    if itype.mode == "free_commitment":
        if charged_amount not in (None, 0):
            raise InstallationError(400, "La instalación gratis con permanencia no se cobra.")
        charged = 0.0
        charge_mode = "first_invoice"
    else:
        if charged_amount is None:
            charged = list_price
        else:
            if charged_amount < 0:
                raise InstallationError(400, "El monto de la instalación no puede ser negativo.")
            charged = effective_price(charged_amount, rate, mode)
            if charged > list_price + 0.005:
                raise InstallationError(400, "El monto cobrado no puede superar el precio de la instalación.")
            if abs(charged - list_price) >= 0.005 and not reason:
                raise InstallationError(400, "Indica el motivo para cambiar el monto de la instalación.")
    if charge_mode not in ("first_invoice", "separate_invoice"):
        raise InstallationError(400, "Forma de cobro de la instalación no válida.")

    return ClientInstallation(
        installation_type_id=itype.id, name=itype.name, mode=itype.mode,
        list_price=money(list_price), charged_amount=money(charged), discount_amount=money(list_price - charged),
        price_includes_tax=itype.price_includes_tax, tax_rate=rate, sri_code=itype.sri_code,
        installed_at=installed_at or date.today(), commitment_months=itype.commitment_months,
        early_termination_mode=itype.early_termination_mode or "prorated",
        early_termination_value=itype.early_termination_value, charge_mode=charge_mode, status="pending",
        price_change_reason=reason if abs(charged - list_price) >= 0.005 else None, notes=notes,
        created_by_id=getattr(user, "id", None), created_by_name=getattr(user, "name", None),
    )


def set_charged_amount(inst: ClientInstallation, amount: float, reason: str | None) -> None:
    """Cambia el monto cobrado de una instalación pagada todavía pendiente. `amount` está en los términos del
    catálogo (con o sin impuesto, según `price_includes_tax`)."""
    if inst.mode == "free_commitment":
        raise InstallationError(400, "La instalación gratis con permanencia no se cobra.")
    if inst.status != "pending":
        raise InstallationError(409, "La instalación ya se facturó: su monto no se puede cambiar.")
    if amount < 0:
        raise InstallationError(400, "El monto de la instalación no puede ser negativo.")
    mode = "included" if inst.price_includes_tax else "excluded"
    charged = effective_price(amount, float(inst.tax_rate or 0), mode)
    list_price = float(inst.list_price)
    if charged > list_price + 0.005:
        raise InstallationError(400, "El monto cobrado no puede superar el precio de la instalación.")
    reason = (reason or "").strip() or None
    changed = abs(charged - list_price) >= 0.005
    if changed and not reason:
        raise InstallationError(400, "Indica el motivo para cambiar el monto de la instalación.")
    inst.charged_amount = money(charged)
    inst.discount_amount = money(list_price - charged)
    inst.price_change_reason = reason if changed else None


def issue_separate_invoice(db: Session, client: Client, inst: ClientInstallation, cfg: SystemSettings,
                           now: datetime | None = None) -> Invoice:
    """Factura solo de instalación (cobro `separate_invoice`). No hace commit."""
    now = now or datetime.now()
    line = installation_line(inst)
    item = make_item(line.description, line.net, line.rate, kind="installation")
    _set_discount(item, line.full, line.labels)
    invoice = Invoice(
        client_id=client.id, period=now.strftime("%m/%Y"), amount=money(line.net), concept=line.description[:255],
        kind="installation", issue_date=now, due_date=resolve_due_date(now, client, cfg), status="pending",
        items=[item],
    )
    db.add(invoice)
    db.flush()
    inst.status = "charged"
    inst.invoice_id = invoice.id
    on_invoice_created(db, invoice, client)
    return invoice
