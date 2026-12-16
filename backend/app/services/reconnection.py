"""
Cargo por reconexión (3.4 de docs/PLAN_INSTALACION_SERVICIOS.md).

Al reactivar a un cliente suspendido **por mora** (su suspensión abierta viene de una factura vencida,
`SuspensionLog.invoice_id`) se deja un cargo pendiente que va en su próxima factura mensual (decisión 8).
Las suspensiones manuales o voluntarias no lo generan. Un administrador puede exonerarlo con motivo: el
cargo queda registrado como `waived`.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_discount import ClientCharge
from app.models.client_plan import ClientPlan
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import rate_for
from app.services.billing_ledger import money


def open_suspension(db: Session, client: Client) -> SuspensionLog | None:
    return (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client.id, SuspensionLog.reactivated_at.is_(None))
        .order_by(SuspensionLog.suspended_at.desc())
        .first()
    )


def _client_plan(db: Session, client: Client):
    cp = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado.in_(("activo", "suspendido")))
        .first()
    )
    return cp.plan if cp else None


def fee_for(db: Session, client: Client, cfg: SystemSettings, log: SuspensionLog | None) -> tuple[float, float] | None:
    """(monto, tasa) del cargo si corresponde cobrarlo al reactivar ahora; None si no corresponde."""
    if not cfg.reconnection_fee_enabled or log is None or log.invoice_id is None:
        return None
    plan = _client_plan(db, client)
    value = plan.reconnection_fee if plan is not None and plan.reconnection_fee is not None else cfg.reconnection_fee_value
    amount = money(value)
    if amount <= 0:
        return None
    rate = rate_for(plan, cfg.fiscal_tax_rate) if plan is not None else float(cfg.fiscal_tax_rate or 0)
    return amount, rate


def preview(db: Session, client: Client) -> dict:
    cfg = db.query(SystemSettings).first() or SystemSettings()
    log = open_suspension(db, client) if not client.active else None
    fee = fee_for(db, client, cfg, log)
    return {"applies": fee is not None, "amount": fee[0] if fee else 0.0, "for_overdue": bool(log and log.invoice_id)}


def charge_on_reactivation(
    db: Session, client: Client, log: SuspensionLog | None, user=None, waive_reason: str | None = None,
) -> ClientCharge | None:
    """Registra el cargo (pendiente, o exonerado con `waive_reason`) si la suspensión fue por mora.
    Llamar antes de cerrar `log`."""
    cfg = db.query(SystemSettings).first() or SystemSettings()
    fee = fee_for(db, client, cfg, log)
    if fee is None:
        return None
    amount, rate = fee
    waived = bool(waive_reason)
    charge = ClientCharge(
        client_id=client.id, kind="reconnection", description="Cargo por reconexión",
        amount=amount, tax_rate=rate, status="waived" if waived else "pending",
        suspension_log_id=log.id if log is not None else None,
        waive_reason=waive_reason if waived else None,
        created_by_id=getattr(user, "id", None), created_by_name=getattr(user, "name", None),
        resolved_at=datetime.now(timezone.utc) if waived else None,
    )
    db.add(charge)
    return charge
