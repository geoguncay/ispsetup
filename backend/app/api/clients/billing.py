"""Clientes: pagos, facturas y generación de factura."""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.invoice import Invoice, periodic_clause
from app.models.payment import ClientPayment
from app.models.system_settings import SystemSettings
from app.schemas.client import (
    InvoicePeriodPreview,
    NextInvoicePreview,
)
from app.schemas.invoice import InvoiceResponse
from app.schemas.payment import PaymentResponse
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_cycle import (
    advance_period,
    billing_day_for,
    compute_invoice_amount,
    generate_invoice_for_client,
    oldest_pending_period,
    oldest_unpaid_period,
    period_bounds_for,
    resolve_due_date,
)

logger = logging.getLogger(__name__)


router = APIRouter()




@router.get("/{client_id}/payments", response_model=list[PaymentResponse])
def get_client_payments(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientPayment]:
    """Obtiene el historial de pagos real del cliente ordenado por fecha de pago desc."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    payments = (
        db.query(ClientPayment)
        .filter(ClientPayment.client_id == client_id)
        .order_by(ClientPayment.payment_date.desc())
        .all()
    )
    return payments



@router.get("/{client_id}/invoices", response_model=list[InvoiceResponse])
def get_client_invoices(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[Invoice]:
    """Obtiene el historial de facturas emitidas al cliente ordenado por fecha de emisión desc."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    invoices = (
        db.query(Invoice)
        .filter(Invoice.client_id == client_id)
        .order_by(Invoice.issue_date.desc())
        .all()
    )
    return invoices



@router.get("/{client_id}/next-invoice-preview", response_model=NextInvoicePreview)
def preview_client_next_invoice(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> NextInvoicePreview:
    """
    Vista previa de Facturación Proyectada en el modal de cliente: cuál es la
    factura "actual" (el periodo más antiguo aún sin pagar, ya generada o no)
    y la proyección del periodo siguiente. Usa el mismo cálculo que la
    generación real (`compute_invoice_amount`, con prorrateo si corresponde),
    así el monto mostrado siempre coincide con el que produciría el botón
    "Generar Factura". No crea ni modifica nada.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id, ClientPlan.estado == "activo")
        .first()
    )
    if not active_client_plan or not active_client_plan.plan:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El cliente no tiene un plan activo asignado.",
        )
    plan = active_client_plan.plan

    now = datetime.now()
    start_date = client.billing_start or client.created_at or now
    cfg = db.query(SystemSettings).first() or SystemSettings()

    now_key = (now.year, now.month)

    def _preview_for(period: str, estimated_issue_date: datetime) -> InvoicePeriodPreview:
        existing = (
            db.query(Invoice)
            .filter(Invoice.client_id == client_id, Invoice.period == period, Invoice.status != "cancelled", periodic_clause())
            .first()
        )
        if existing:
            return InvoicePeriodPreview(
                period=period, amount=float(existing.amount), due_date=existing.due_date,
                is_prorated=False, can_generate=False,
                invoice_id=existing.id, invoice_status=existing.status,
            )
        amount, is_prorated = compute_invoice_amount(client, plan, cfg, period)
        month, year = int(period[:2]), int(period[3:])
        # Nunca se puede generar un periodo futuro por adelantado, aunque no
        # tenga factura todavía (ej. cuando ya está todo pagado hasta hoy y
        # esto es solo la proyección del próximo periodo).
        can_generate = (year, month) <= now_key
        return InvoicePeriodPreview(
            period=period, amount=amount, due_date=resolve_due_date(estimated_issue_date, client, cfg),
            is_prorated=is_prorated, can_generate=can_generate,
        )

    current_period = oldest_unpaid_period(db, client_id, start_date, now)
    next_period = advance_period(current_period)
    next_month, next_year = int(next_period[:2]), int(next_period[3:])
    target_day = billing_day_for(client, cfg)
    next_period_start, _ = period_bounds_for(target_day, next_year, next_month)

    return NextInvoicePreview(
        plan_name=plan.name,
        current=_preview_for(current_period, now),
        next=_preview_for(next_period, next_period_start),
    )



@router.post("/{client_id}/generate-invoice", response_model=InvoiceResponse, status_code=status.HTTP_201_CREATED)
def generate_client_invoice(client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> Invoice:
    """
    Genera de forma manual e inmediata una factura para el cliente, sin esperar
    al día/hora configurados en Ajustes > Facturación.

    Usado por el botón "Generar Factura" de Facturación Proyectada, en el modal
    de edición del cliente. Requiere que el cliente tenga un plan activo
    asignado. Si tiene periodos atrasados sin facturar (ej. se le asignó el
    plan varios meses después de su fecha de alta/inicio de facturación),
    genera el más antiguo primero; solo se rechaza si el cliente ya tiene
    facturados todos los periodos hasta el actual inclusive.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id, ClientPlan.estado == "activo")
        .first()
    )
    if not active_client_plan or not active_client_plan.plan:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El cliente no tiene un plan activo asignado.",
        )

    now = datetime.now()
    start_date = client.billing_start or client.created_at or now
    target_period = oldest_pending_period(db, client_id, start_date, now)

    existing_invoice = (
        db.query(Invoice)
        .filter(
            Invoice.client_id == client_id, Invoice.period == target_period,
            Invoice.status != "cancelled", periodic_clause(),
        )
        .first()
    )
    if existing_invoice:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El cliente ya tiene una factura para el periodo {target_period}.",
        )

    cfg = db.query(SystemSettings).first() or SystemSettings()
    new_invoice = generate_invoice_for_client(db, client, active_client_plan.plan, cfg, now, period=target_period)
    db.commit()
    db.refresh(new_invoice)

    log_event(
        db, AuditAction.CREATE_INVOICE,
        entity_type="Invoice", entity_id=new_invoice.id,
        entity_name=f"Factura {new_invoice.period} · {client.full_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Factura generada manualmente desde Facturación Proyectada",
            client=client.full_name, period=new_invoice.period, amount=new_invoice.amount,
        ),
    )
    return new_invoice
