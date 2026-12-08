"""
Asignación de plan a un cliente (cambio inmediato o para el próximo periodo).

Fuente única de la lógica de `POST /clients/{id}/assign-plan` y del cambio de plan masivo
(`app/services/bulk/change_plan.py`). No registra auditoría: lo hace quien la llama.
"""
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import (
    compute_plan_change_proration,
    effective_price,
    resolve_due_date,
)
from app.services.plan_change import apply_plan_change


class PlanAssignmentError(Exception):
    """Error esperado al asignar un plan; `status_code` es el que usaría la API."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


@dataclass
class PlanAssignmentResult:
    mode: str  # "immediate" | "next_period"
    message: str
    adjustment_invoice: Invoice | None = None

    @property
    def adjustment_amount(self) -> float | None:
        return float(self.adjustment_invoice.amount) if self.adjustment_invoice else None


def current_plan_of(db: Session, client: Client) -> Plan | None:
    cp = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )
    return cp.plan if cp else None


def assign_plan(db: Session, client: Client, new_plan: Plan, mode: str) -> PlanAssignmentResult:
    """
    - "immediate": cancela el plan activo, sincroniza MikroTik y activa el nuevo. Si había un plan
      distinto, genera una factura de ajuste prorrateada (cargo o crédito).
    - "next_period": deja el cambio pendiente; se aplica al generar la próxima factura mensual.
    Lanza `PlanAssignmentError` ante errores esperados (400/502).
    """
    old_plan = current_plan_of(db, client)

    if old_plan and old_plan.id == new_plan.id and mode == "immediate":
        raise PlanAssignmentError(400, "El cliente ya tiene asignado este plan.")

    if mode == "next_period":
        if not old_plan:
            raise PlanAssignmentError(
                400, "El cliente no tiene un plan activo; usa el cambio inmediato para la primera asignación."
            )
        client.pending_plan_id = new_plan.id
        client.pending_plan_requested_at = datetime.now(timezone.utc)
        db.commit()
        return PlanAssignmentResult(
            mode="next_period",
            message=f"El cambio a \"{new_plan.name}\" se aplicará automáticamente al iniciar el próximo periodo de facturación.",
        )

    adjustment_invoice = None
    if old_plan and old_plan.id != new_plan.id:
        cfg = db.query(SystemSettings).first() or SystemSettings()
        now = datetime.now()
        old_price = effective_price(old_plan.price, cfg.fiscal_tax_rate, cfg.billing_price_mode)
        new_price = effective_price(new_plan.price, cfg.fiscal_tax_rate, cfg.billing_price_mode)
        amount, days_remaining, days_in_period = compute_plan_change_proration(old_price, new_price, client, cfg, now)
        if amount != 0 and days_remaining > 0:
            issue_date = datetime.now(timezone.utc)
            adjustment_invoice = Invoice(
                client_id=client.id,
                plan_id=new_plan.id,
                period=now.strftime("%m/%Y"),
                amount=amount,
                concept=(
                    f"Ajuste por cambio de plan: {old_plan.name} → {new_plan.name} "
                    f"({days_remaining} de {days_in_period} días restantes del periodo actual)"
                ),
                issue_date=issue_date,
                due_date=resolve_due_date(issue_date, client, cfg),
                status="pending",
            )
            db.add(adjustment_invoice)

    try:
        apply_plan_change(db, client, new_plan)
    except Exception as e:
        db.rollback()
        raise PlanAssignmentError(502, f"Fallo al actualizar la velocidad en MikroTik: {str(e)}")

    # Un cambio inmediato reemplaza cualquier cambio diferido que hubiera quedado pendiente.
    if client.pending_plan_id:
        client.pending_plan_id = None
        client.pending_plan_requested_at = None
        db.commit()

    message = "Plan actualizado correctamente."
    if adjustment_invoice:
        if adjustment_invoice.amount > 0:
            message += f" Se generó un cargo de ajuste de ${adjustment_invoice.amount:.2f} por el cambio a mitad de periodo."
        else:
            message += f" Se generó un crédito de ${abs(adjustment_invoice.amount):.2f} a favor del cliente por el cambio a mitad de periodo."
    return PlanAssignmentResult(mode="immediate", message=message, adjustment_invoice=adjustment_invoice)
