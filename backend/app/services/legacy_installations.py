"""
Fase 7 de docs/PLAN_INSTALACION_SERVICIOS.md: pasar las instalaciones del sistema anterior al modelo nuevo.

Antes, la instalación era un servicio adicional no recurrente: entraba en la primera factura (línea
`one_time` con `custom_service_id`) y se quitaba del cliente. Este módulo, para los servicios que elija el
administrador:

- crea (o reutiliza, por nombre) un tipo de instalación pagada, sin permanencia, con el mismo precio;
- a cada cliente que todavía tiene el servicio asignado (por facturar) le crea una instalación `pending` y le
  quita el servicio, así se cobra una sola vez, como línea `installation`;
- por cada factura vigente que ya cobró el servicio crea una instalación `charged` que apunta a esa factura,
  sin permanencia. Las facturas no se tocan.

Es idempotente: una factura que ya tiene su instalación no se vuelve a convertir y un cliente con una
instalación por facturar no recibe otra. `dry_run` calcula lo mismo sin guardar.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import date

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.billing_ledger import InvoiceItem
from app.models.client import Client
from app.models.client import client_custom_services_association as ccs
from app.models.client_installation import ClientInstallation
from app.models.custom_service import CustomService
from app.models.installation_type import InstallationType
from app.models.invoice import Invoice
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import _item_amount, item_price, rate_for
from app.services.billing_ledger import money

MIGRATION_NOTE = "Convertida del servicio «{}» (sistema anterior)."


class LegacyInstallationError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _looks_like_installation(name: str) -> bool:
    return "instal" in (name or "").lower()


def _charged_items(db: Session, service_ids: list):
    """Líneas de facturas vigentes que cobraron alguno de los servicios y que aún no tienen instalación."""
    converted = select(ClientInstallation.invoice_id).where(ClientInstallation.invoice_id.is_not(None))
    return (
        db.query(InvoiceItem, Invoice)
        .join(Invoice, Invoice.id == InvoiceItem.invoice_id)
        .filter(
            InvoiceItem.custom_service_id.in_(service_ids),
            Invoice.status != "cancelled",
            Invoice.id.not_in(converted),
        )
        .order_by(Invoice.issue_date.asc())
        .all()
    )


def candidates(db: Session) -> list[dict]:
    """Servicios no recurrentes con lo que se convertiría de cada uno."""
    services = (
        db.query(CustomService).filter(CustomService.recurring.is_(False)).order_by(CustomService.name).all()
    )
    if not services:
        return []
    ids = [s.id for s in services]
    pending = dict(
        db.execute(
            select(ccs.c.custom_service_id, func.count()).where(ccs.c.custom_service_id.in_(ids))
            .group_by(ccs.c.custom_service_id)
        ).all()
    )
    charged: dict = {}
    for item, _invoice in _charged_items(db, ids):
        charged[item.custom_service_id] = charged.get(item.custom_service_id, 0) + 1
    type_names = {n for (n,) in db.query(InstallationType.name).filter(
        InstallationType.name.in_([s.name for s in services])
    )}
    return [
        {
            "id": s.id,
            "name": s.name,
            "price": float(s.price),
            "price_includes_tax": s.price_includes_tax,
            "active": s.active,
            "suggested": _looks_like_installation(s.name),
            "pending_clients": int(pending.get(s.id, 0)),
            "charged_invoices": int(charged.get(s.id, 0)),
            "type_exists": s.name in type_names,
        }
        for s in services
    ]


@dataclass
class ServiceResult:
    service_id: uuid.UUID
    name: str
    installation_type_id: uuid.UUID | None = None
    type_created: bool = False
    pending_created: int = 0
    charged_created: int = 0
    deactivated: bool = False
    skipped: list[dict] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "service_id": self.service_id,
            "name": self.name,
            "installation_type_id": self.installation_type_id,
            "type_created": self.type_created,
            "pending_created": self.pending_created,
            "charged_created": self.charged_created,
            "deactivated": self.deactivated,
            "skipped": self.skipped,
        }


def _installation_type(db: Session, service: CustomService, result: ServiceResult) -> InstallationType:
    itype = db.query(InstallationType).filter(InstallationType.name == service.name).first()
    if itype is None:
        itype = InstallationType(
            name=service.name, description=service.description, mode="paid", price=service.price,
            price_includes_tax=service.price_includes_tax, tax_rate=service.tax_rate,
            commitment_months=None, early_termination_mode="prorated", medium=None,
            sri_code=service.sri_code, active=service.active,
        )
        db.add(itype)
        db.flush()
        result.type_created = True
    result.installation_type_id = itype.id
    return itype


def _new_installation(
    client_id, itype: InstallationType, service: CustomService, *, list_price: float, charged: float,
    rate: float, installed_at: date, status: str, invoice_id=None, reason: str | None = None, user=None,
) -> ClientInstallation:
    list_price = max(list_price, charged)
    discount = money(list_price - charged)
    return ClientInstallation(
        client_id=client_id, installation_type_id=itype.id, name=service.name, mode="paid",
        list_price=money(list_price), charged_amount=money(charged), discount_amount=discount,
        price_includes_tax=service.price_includes_tax, tax_rate=rate, sri_code=service.sri_code,
        installed_at=installed_at, commitment_months=None, early_termination_mode="prorated",
        early_termination_value=None, charge_mode="first_invoice", status=status, invoice_id=invoice_id,
        price_change_reason=reason if discount > 0 else None, notes=MIGRATION_NOTE.format(service.name),
        created_by_id=getattr(user, "id", None), created_by_name=getattr(user, "name", None),
    )


def _client_start(client: Client) -> date:
    for value in (client.billing_start, client.created_at):
        if value is not None:
            return value.date() if hasattr(value, "date") else value
    return date.today()


def convert(
    db: Session, service_ids: list, *, deactivate: bool = True, dry_run: bool = False, user=None,
) -> list[dict]:
    """Convierte los servicios elegidos. No hace commit; con `dry_run` deshace todo al terminar."""
    if not service_ids:
        raise LegacyInstallationError(400, "Elige al menos un servicio.")
    services = db.query(CustomService).filter(CustomService.id.in_(service_ids)).all()
    if len(services) != len(set(service_ids)):
        raise LegacyInstallationError(404, "Alguno de los servicios no existe.")
    recurring = [s.name for s in services if s.recurring]
    if recurring:
        raise LegacyInstallationError(400, f"Solo se convierten servicios de pago único: {', '.join(recurring)}.")

    cfg = db.query(SystemSettings).first()
    default_rate = float(cfg.fiscal_tax_rate) if cfg is not None else 0.0
    savepoint = db.begin_nested() if dry_run else None
    results = []
    try:
        for service in sorted(services, key=lambda s: s.name):
            result = ServiceResult(service_id=service.id, name=service.name)
            itype = _installation_type(db, service, result)
            rate = rate_for(service, default_rate)
            list_price = item_price(service, default_rate)

            # Por facturar: el servicio sigue asignado al cliente.
            rows = db.execute(
                select(ccs.c.client_id, ccs.c.unit_price).where(ccs.c.custom_service_id == service.id)
            ).all()
            for client_id, unit_price in rows:
                client = db.get(Client, client_id)
                has_pending = db.query(ClientInstallation.id).filter(
                    ClientInstallation.client_id == client_id, ClientInstallation.status == "pending"
                ).first()
                if has_pending:
                    result.skipped.append({
                        "client_id": client_id, "client_name": client.full_name,
                        "reason": "Ya tiene una instalación por facturar; el servicio se dejó asignado.",
                    })
                    continue
                charged = _item_amount(service, unit_price, default_rate) if unit_price is not None else list_price
                db.add(_new_installation(
                    client_id, itype, service, list_price=list_price, charged=charged, rate=rate,
                    installed_at=_client_start(client), status="pending",
                    reason="Precio pactado del servicio anterior", user=user,
                ))
                db.execute(delete(ccs).where(ccs.c.client_id == client_id, ccs.c.custom_service_id == service.id))
                result.pending_created += 1

            # Ya facturadas: una instalación cobrada por factura, sin permanencia.
            seen: set = set()
            for item, invoice in _charged_items(db, [service.id]):
                if invoice.id in seen:  # una factura, una instalación
                    continue
                seen.add(invoice.id)
                charged = float(item.amount)
                issued = invoice.issue_date.date() if invoice.issue_date else date.today()
                db.add(_new_installation(
                    invoice.client_id, itype, service, list_price=charged + float(item.discount_amount or 0),
                    charged=charged, rate=float(item.tax_rate or 0), installed_at=issued, status="charged",
                    invoice_id=invoice.id, reason=item.discount_label, user=user,
                ))
                result.charged_created += 1
            db.flush()

            remaining = db.execute(
                select(func.count()).select_from(ccs).where(ccs.c.custom_service_id == service.id)
            ).scalar()
            if deactivate and service.active and not remaining:
                service.active = False
                result.deactivated = True
            results.append(result.as_dict())
        db.flush()
    finally:
        if savepoint is not None:
            savepoint.rollback()
    return results
