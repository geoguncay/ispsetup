"""
Endpoints API para Invoice (Facturas)
"""
import re
import uuid
import logging
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException, status as http_status, Depends
from sqlalchemy.orm import Session

from app.core.deps import AdminOrTechnician, AdminOnly, DBSession
from app.models.invoice import Invoice
from app.models.client import Client
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.schemas.invoice import InvoiceEdit, InvoiceResponse, InvoiceUpdate, InvoiceCreate, InvoiceVoid
from app.services.billing_ledger import (
    UNPAID_STATUSES,
    LedgerError,
    has_payment_allocations,
    on_invoice_created,
    recompute_invoice,
    release_invoice_credit,
    sync_items_with_amount,
    void_invoice as ledger_void_invoice,
)
from app.workers.billing import generate_monthly_invoices
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event

PERIOD_PATTERN = r"^(0[1-9]|1[0-2])/\d{4}$"

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/invoices", tags=["invoices"])


def _tax_rate(db) -> float:
    cfg = db.query(SystemSettings).first()
    return float(cfg.fiscal_tax_rate) if cfg and cfg.fiscal_tax_rate is not None else 0.0


def _strip_tz(dt: datetime) -> datetime:
    """Normaliza a naive-UTC para poder comparar sin importar si `dt` trae zona horaria o no."""
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


@router.post("", response_model=InvoiceResponse, status_code=http_status.HTTP_201_CREATED)
def create_invoice(
    payload: InvoiceCreate,
    db: DBSession,
    current_user: AdminOrTechnician
) -> Invoice:
    """
    Crea una factura de forma manual para un cliente.
    """
    # Verificar si el cliente existe
    client = db.get(Client, payload.client_id)
    if not client:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Cliente no encontrado"
        )

    # Si se envía plan_id, verificar que exista
    if payload.plan_id:
        plan = db.get(Plan, payload.plan_id)
        if not plan:
            raise HTTPException(
                status_code=http_status.HTTP_400_BAD_REQUEST,
                detail="El plan especificado no existe."
            )

    issue_date = datetime.now()
    if _strip_tz(payload.due_date) < _strip_tz(issue_date):
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="La fecha de vencimiento no puede ser anterior a la fecha de emisión de la factura.",
        )

    new_invoice = Invoice(
        client_id=payload.client_id,
        plan_id=payload.plan_id,
        period=payload.period,
        amount=payload.amount,
        concept=payload.concept,
        issue_date=issue_date,
        due_date=payload.due_date,
        status="pending"
    )
    sync_items_with_amount(new_invoice, _tax_rate(db))
    db.add(new_invoice)
    on_invoice_created(db, new_invoice, client)
    db.commit()
    db.refresh(new_invoice)
    log_event(
        db, AuditAction.CREATE_INVOICE,
        entity_type="Invoice", entity_id=new_invoice.id,
        entity_name=f"Factura {new_invoice.period} · {client.full_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Factura manual creada", client=client.full_name, period=new_invoice.period,
            amount=new_invoice.amount, due_date=new_invoice.due_date,
        ),
    )
    return new_invoice



@router.get("", response_model=list[InvoiceResponse])
def get_invoices(
    db: DBSession,
    _: AdminOrTechnician,
    client_id: uuid.UUID | None = None,
    status: str | None = None,
    overdue: bool | None = None
) -> list[Invoice]:
    """
    Obtiene el listado de facturas. Soporta filtros de cliente, estado y vencidas.
    """
    query = db.query(Invoice)

    if client_id:
        query = query.filter(Invoice.client_id == client_id)

    if status:
        if status not in ("pending", "partial", "paid", "overdue", "cancelled"):
            raise HTTPException(
                status_code=http_status.HTTP_400_BAD_REQUEST,
                detail="Estado de factura inválido. Use: 'pending', 'partial', 'paid', 'overdue', 'cancelled'"
            )
        query = query.filter(Invoice.status == status)

    if overdue is not None:
        now = datetime.now()
        if overdue:
            # Facturas que pasaron su fecha de vencimiento y no están pagadas
            query = query.filter(
                Invoice.status.in_(UNPAID_STATUSES),
                Invoice.due_date < now
            )
        else:
            # Facturas no vencidas o pagadas
            query = query.filter(
                (Invoice.status == "paid") | (Invoice.due_date >= now)
            )

    # Ordenar por fecha de emisión más reciente primero
    return query.order_by(Invoice.issue_date.desc()).all()


@router.get("/{invoice_id}", response_model=InvoiceResponse)
def get_invoice(
    invoice_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician
) -> Invoice:
    """
    Obtiene el detalle de una factura específica por su ID.
    """
    invoice = db.get(Invoice, invoice_id)
    if not invoice:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Factura no encontrada"
        )
    return invoice


@router.get("/{invoice_id}/pdf")
def get_invoice_pdf(invoice_id: uuid.UUID, db: DBSession, _: AdminOrTechnician):
    """Factura en PDF con sus líneas, impuestos y pagos aplicados."""
    from app.api.client_billing import _download, render_invoice

    invoice = db.get(Invoice, invoice_id)
    if not invoice:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail="Factura no encontrada")
    return _download(*render_invoice(db, invoice))


@router.post("/{invoice_id}/void", response_model=InvoiceResponse)
def void_invoice(
    invoice_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
    payload: InvoiceVoid | None = None,
) -> Invoice:
    """
    Anula una factura con pagos aplicados (pagada o parcial): el registro queda para auditoría pero
    pasa a "cancelled" y deja de contar en totales. Los pagos dedicados solo a esta factura también se
    anulan (dejan de contar en Caja); la parte de un pago que cubrió otras facturas y el saldo a favor
    aplicado vuelven al saldo a favor del cliente.

    Las facturas sin ningún pago no se anulan: se editan o se eliminan (PUT y DELETE).
    """
    invoice = db.get(Invoice, invoice_id)
    if not invoice:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail="Factura no encontrada")

    try:
        cancelled_payments = ledger_void_invoice(
            db, invoice, reason=payload.reason if payload else None, user_id=current_user.id,
        )
    except LedgerError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    db.commit()
    db.refresh(invoice)

    log_event(
        db, AuditAction.VOID_INVOICE,
        entity_type="Invoice", entity_id=invoice.id,
        entity_name=f"Factura {invoice.period} · {invoice.client.full_name if invoice.client else ''}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Factura anulada", period=invoice.period, amount=invoice.amount, reason=invoice.cancel_reason,
            cancelled_payment_ids=[str(p.id) for p in cancelled_payments],
        ),
    )
    return invoice


@router.put("/{invoice_id}", response_model=InvoiceResponse)
def edit_invoice(
    invoice_id: uuid.UUID,
    payload: InvoiceEdit,
    db: DBSession,
    current_user: AdminOrTechnician,
) -> Invoice:
    """
    Edita una factura con saldo (pendiente, parcial o vencida). El monto no puede quedar por debajo
    de lo ya aplicado. Si cambia el monto, las líneas se ajustan para que sigan sumando el total.
    No aplica a facturas pagadas o anuladas.
    """
    invoice = db.get(Invoice, invoice_id)
    if not invoice:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail="Factura no encontrada")

    if invoice.status not in UNPAID_STATUSES:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Solo se pueden editar facturas pendientes, parciales o vencidas.",
        )

    update_data = payload.model_dump(exclude_unset=True)
    if not update_data:
        raise HTTPException(status_code=http_status.HTTP_400_BAD_REQUEST, detail="No se envió ningún cambio.")

    if "period" in update_data and not re.match(PERIOD_PATTERN, update_data["period"]):
        raise HTTPException(status_code=http_status.HTTP_400_BAD_REQUEST, detail="El periodo debe tener el formato MM/AAAA.")

    new_due_date = update_data.get("due_date", invoice.due_date)
    if _strip_tz(new_due_date) < _strip_tz(invoice.issue_date):
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="La fecha de vencimiento no puede ser anterior a la fecha de emisión de la factura.",
        )

    if "amount" in update_data and update_data["amount"] + 0.005 < float(invoice.amount_paid or 0):
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail=f"El monto no puede ser menor a lo ya pagado (${float(invoice.amount_paid):.2f}).",
        )

    before = {field: getattr(invoice, field) for field in update_data}
    for field, value in update_data.items():
        setattr(invoice, field, value)

    if "amount" in update_data or "concept" in update_data:
        sync_items_with_amount(invoice, _tax_rate(db))
    # Recalcula el estado: un vencimiento corregido hacia el futuro deja de estar "vencida", y un
    # monto que baja hasta lo ya pagado la deja "pagada".
    if invoice.status == "overdue":
        invoice.overdue_at = None
    recompute_invoice(invoice)

    db.commit()
    db.refresh(invoice)

    log_event(
        db, AuditAction.UPDATE_INVOICE,
        entity_type="Invoice", entity_id=invoice.id,
        entity_name=f"Factura {invoice.period} · {invoice.client.full_name if invoice.client else ''}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Factura editada",
            changes=changed_fields(before, {field: getattr(invoice, field) for field in update_data}),
        ),
    )
    return invoice


@router.delete("/{invoice_id}", status_code=http_status.HTTP_204_NO_CONTENT)
def delete_invoice(
    invoice_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
) -> None:
    """
    Elimina definitivamente una factura pendiente, parcial o vencida que no tenga ningún pago
    asociado (las que tienen pagos se anulan, no se eliminan). Si tenía saldo a favor aplicado,
    ese saldo vuelve al cliente.
    """
    invoice = db.get(Invoice, invoice_id)
    if not invoice:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail="Factura no encontrada")

    if invoice.status not in UNPAID_STATUSES or has_payment_allocations(invoice):
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Solo se pueden eliminar facturas pendientes o vencidas sin pagos asociados.",
        )
    release_invoice_credit(db, invoice, user_id=current_user.id)

    period = invoice.period
    amount = invoice.amount
    client_name = invoice.client.full_name if invoice.client else ""
    db.delete(invoice)
    db.commit()

    log_event(
        db, AuditAction.DELETE_INVOICE,
        entity_type="Invoice", entity_id=invoice_id,
        entity_name=f"Factura {period} · {client_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Factura eliminada", period=period, amount=amount),
    )


@router.post("/generate-monthly")
def trigger_monthly_billing(
    db: DBSession,
    current_user: AdminOnly
):
    """
    Dispara manualmente el proceso de facturación mensual para el mes en curso.
    Útil para testing y facturaciones manuales inmediatas.
    """
    result = generate_monthly_invoices(
        force=True, audit_user_id=str(current_user.id), audit_user_name=current_user.name
    )
    if result.get("status") == "error":
        raise HTTPException(
            status_code=http_status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=result.get("detail", "Error al generar facturas")
        )
    return result
