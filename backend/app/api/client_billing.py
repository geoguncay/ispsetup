"""
Reporte de facturación del cliente para la pestaña Facturación del perfil:
resumen de cuenta, libro de movimientos con saldo corrido, serie mensual y aplicar saldo a favor.
"""
import uuid
from dataclasses import asdict
from datetime import date, datetime, time
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.schemas.billing_report import (
    ApplyCreditResult,
    BillingAuditEvent,
    BillingSummary,
    LedgerPage,
    MonthlyBillingPoint,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_ledger import apply_credit, credit_balance, money
from app.services.billing_report import billing_monthly, billing_summary, build_ledger, filter_ledger

router = APIRouter(prefix="/clients", tags=["client-billing"])

LedgerType = Literal["invoice", "payment", "credit"]


def _client_or_404(db, client_id: uuid.UUID) -> Client:
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return client


@router.get("/{client_id}/billing/summary", response_model=BillingSummary)
def get_billing_summary(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
    months: int = Query(default=12, ge=1, le=60),
):
    """Saldo, deuda vencida y su antigüedad, saldo a favor, próxima factura, suspensión estimada,
    puntualidad y totales de los últimos `months` meses."""
    summary = billing_summary(db, _client_or_404(db, client_id), months=months)
    aging = summary["aging"]
    summary["aging"] = {
        "current": aging["current"], "d1_30": aging["1_30"], "d31_60": aging["31_60"],
        "d61_90": aging["61_90"], "d90_plus": aging["90_plus"],
    }
    return summary


@router.get("/{client_id}/billing/ledger", response_model=LedgerPage)
def get_billing_ledger(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    type: list[LedgerType] | None = Query(default=None),
    status_filter: list[str] | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None, max_length=100),
    order: Literal["asc", "desc"] = "desc",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=500),
):
    """
    Estado de cuenta: facturas (cargos), pagos y ajustes a favor (abonos) con el saldo corrido.
    Los filtros no alteran el saldo corrido; `opening_balance` es el saldo antes de `date_from`.
    """
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="La fecha inicial no puede ser posterior a la final.")
    client = _client_or_404(db, client_id)
    rows = build_ledger(db, client)
    opening, filtered = filter_ledger(
        rows,
        date_from=datetime.combine(date_from, time.min) if date_from else None,
        date_to=datetime.combine(date_to, time.max) if date_to else None,
        types=set(type) if type else None,
        statuses=set(status_filter) if status_filter else None,
        q=q,
    )
    in_range = [r for r in rows if (not date_to or r.date <= datetime.combine(date_to, time.max))]
    closing = in_range[-1].balance_after if in_range else 0.0

    totals = {
        "charges": money(sum(r.charge for r in filtered if r.affects_balance)),
        "credits": money(sum(r.credit for r in filtered if r.affects_balance)),
    }
    ordered = filtered if order == "asc" else list(reversed(filtered))
    page_rows = ordered[(page - 1) * page_size: page * page_size]
    return {
        "opening_balance": opening,
        "closing_balance": closing,
        "totals": totals,
        "total": len(filtered),
        "page": page,
        "page_size": page_size,
        "entries": [asdict(r) for r in page_rows],
    }


@router.get("/{client_id}/billing/monthly", response_model=list[MonthlyBillingPoint])
def get_billing_monthly(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
    months: int = Query(default=12, ge=1, le=60),
):
    """Facturado, cobrado, ajustes a favor y saldo al cierre de cada uno de los últimos `months` meses."""
    return billing_monthly(db, _client_or_404(db, client_id), months=months)


@router.post("/{client_id}/billing/apply-credit", response_model=ApplyCreditResult)
def apply_client_credit(client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician):
    """Aplica el saldo a favor del cliente a sus facturas abiertas, de la más antigua a la más nueva."""
    client = _client_or_404(db, client_id)
    applied = apply_credit(db, client, user_id=current_user.id)
    if applied <= 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="No hay saldo a favor o facturas con saldo pendiente.")
    db.commit()
    remaining = credit_balance(db, client.id)
    log_event(
        db, AuditAction.APPLY_CLIENT_CREDIT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Saldo a favor aplicado", applied=applied, remaining=remaining),
    )
    return {"applied": applied, "credit_balance": remaining}


@router.get("/{client_id}/billing/audit", response_model=list[BillingAuditEvent])
def get_billing_audit(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
    invoice_id: uuid.UUID | None = None,
    payment_id: uuid.UUID | None = None,
):
    """
    Historial de auditoría de una factura o un pago del cliente (quién la creó, editó, cobró o anuló).
    Para técnicos y admins: el registro de auditoría completo sigue siendo solo de admins.
    """
    if (invoice_id is None) == (payment_id is None):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Indica invoice_id o payment_id.")
    entity = db.get(Invoice, invoice_id) if invoice_id else db.get(ClientPayment, payment_id)
    if entity is None or entity.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento no encontrado para este cliente")

    entity_ids = {str(entity.id)}
    if invoice_id:
        # Los cobros se registran sobre el pago: se suman los de los pagos aplicados a la factura.
        entity_ids |= {str(a.payment_id) for a in entity.allocations}
    logs = (
        db.query(AuditLog)
        .filter(AuditLog.entity_id.in_(entity_ids))
        .order_by(AuditLog.created_at.asc())
        .limit(200)
        .all()
    )
    return [
        {
            "action": log.action, "created_at": log.created_at, "user_name": log.user_name,
            "summary": (log.detail or {}).get("summary") if isinstance(log.detail, dict) else None,
            "entity_type": log.entity_type, "entity_id": log.entity_id,
        }
        for log in logs
    ]
