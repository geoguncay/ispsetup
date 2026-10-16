"""
Endpoints API para ClientPayment (Pagos)
"""
import uuid
import logging
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from fastapi import APIRouter, HTTPException, status, Depends, Response, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.deps import AdminOrTechnician, DBSession, CurrentUser
from app.models.payment import ClientPayment
from app.models.invoice import Invoice
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.suspension_log import SuspensionLog
from app.models.company import Company
from app.models.system_settings import SystemSettings
from app.schemas.payment import PaymentCreate, PaymentResponse, PaymentListResponse
from app.core.security import decrypt_secret
from app.services.router.pppoe import sync_pppoe_secret_in_router
from app.services.router.address_list import unsuspend_ip_in_firewall
from app.services.router.queue import toggle_client_queue
from app.services.notifications.twilio_service import send_suspension_notification
from app.services.pdf_generator import generate_receipt_pdf
from app.services.audit_service import AuditAction, audit_detail, log_event

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/payments", tags=["payments"])


def _strip_tz(dt: datetime) -> datetime:
    """Normaliza a naive-UTC para poder comparar sin importar si `dt` trae zona horaria o no."""
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


@router.post("", response_model=PaymentResponse)
def create_payment(
    payment_in: PaymentCreate,
    db: DBSession,
    current_user: CurrentUser
) -> ClientPayment:
    """
    Registra un pago manual para una factura:
    - Marca la factura como 'pagada'.
    - Crea el registro del pago asignando el usuario que cobra.
    - Si el cliente está suspendido/inactivo, lo reactiva automáticamente en la base de datos y en MikroTik.
    """
    invoice = db.get(Invoice, payment_in.invoice_id)
    if not invoice:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Factura no encontrada"
        )
        
    if invoice.status == "paid":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La factura ya se encuentra pagada"
        )

    now = datetime.now()
    payment_date = payment_in.payment_date or now
    if _strip_tz(payment_date) > now:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La fecha de pago no puede ser futura.",
        )

    # 1. Marcar la factura como pagada
    invoice.status = "paid"

    # 2. Registrar el pago (payment_date puede ser anterior a hoy: el cobro
    # real ocurrió antes de que se registre en el sistema)
    payment = ClientPayment(
        client_id=invoice.client_id,
        invoice_id=invoice.id,
        amount=payment_in.amount,
        payment_date=payment_date,
        method=payment_in.method,
        status="completed",
        notes=payment_in.notes,
        user_id=current_user.id
    )
    db.add(payment)

    client = invoice.client
    client_was_reactivated = not client.active

    # 3. Reactivar cliente si estaba inactivo/suspendido
    if not client.active:
        logger.info(f"Detectado cliente suspendido {client.full_name} ({client.id}). Procediendo a reactivación...")
        client.active = True

        # Activar su plan suspendido
        suspended_plan = (
            db.query(ClientPlan)
            .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "suspendido")
            .first()
        )
        if suspended_plan:
            suspended_plan.estado = "activo"
            
        # Reactivar en MikroTik
        if client.access_method == "static" and client.static_ip:
            try:
                unsuspend_ip_in_firewall(client.router, client.static_ip.ip)
                toggle_client_queue(client.router, client.static_ip.ip, disabled=False)
            except Exception as e:
                db.rollback()
                logger.error(f"Fallo al reactivar en MikroTik para IP Estática: {str(e)}")
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Pago registrado pero falló la reactivación en MikroTik: {str(e)}"
                )
        elif client.access_method == "pppoe" and client.pppoe_secret:
            try:
                password_dec = decrypt_secret(client.pppoe_secret.ppp_password)
                profile_name = client.pppoe_secret.profile.name if client.pppoe_secret.profile else "default"
                sync_pppoe_secret_in_router(
                    router=client.router,
                    username=client.pppoe_secret.ppp_username,
                    password=password_dec,
                    profile_name=profile_name,
                    client_name=client.full_name,
                    disabled=False
                )
            except Exception as e:
                db.rollback()
                logger.error(f"Fallo al reactivar en MikroTik para cuenta PPPoE: {str(e)}")
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Pago registrado pero falló la reactivación de cuenta PPPoE en MikroTik: {str(e)}"
                )
                
        # Cerrar el SuspensionLog activo
        log = (
            db.query(SuspensionLog)
            .filter(SuspensionLog.client_id == client.id, SuspensionLog.reactivated_at == None)
            .order_by(SuspensionLog.suspended_at.desc())
            .first()
        )
        if log:
            log.reactivated_at = datetime.now()
            log.user_id = current_user.id
            
        # Disparar SMS de notificación (no bloqueante)
        try:
            send_suspension_notification(client.full_name, client.phone, is_suspension=False)
        except Exception as notification_error:
            logger.warning(f"Error al enviar notificación de reactivación por pago: {notification_error}")
            
    db.commit()
    db.refresh(payment)
    log_event(
        db, AuditAction.CREATE_PAYMENT,
        entity_type="Payment", entity_id=payment.id,
        entity_name=f"Pago · {client.full_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Pago registrado", client=client.full_name, invoice_id=invoice.id,
            amount=payment.amount, method=payment.method,
            client_reactivated=client_was_reactivated,
        ),
    )
    return payment


PaymentPeriod = Literal["day", "week", "month", "quarter", "semester", "year", "custom"]


def _period_bounds(period: str, ref: date, date_from: date | None, date_to: date | None) -> tuple[date, date]:
    """Rango [inicio, fin] (ambos inclusivos) del periodo calendario que contiene `ref`.

    Semana lunes-domingo; trimestre y semestre de calendario (T1 = ene-mar, S1 = ene-jun).
    """
    if period == "day":
        return ref, ref
    if period == "week":
        start = ref - timedelta(days=ref.weekday())
        return start, start + timedelta(days=6)
    if period in ("month", "quarter", "semester", "year"):
        span = {"month": 1, "quarter": 3, "semester": 6, "year": 12}[period]
        first_month = ((ref.month - 1) // span) * span + 1
        start = date(ref.year, first_month, 1)
        end_month = first_month + span
        end = date(ref.year + (end_month > 12), (end_month - 1) % 12 + 1, 1) - timedelta(days=1)
        return start, end
    # custom
    if not date_from or not date_to:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El periodo personalizado requiere date_from y date_to.",
        )
    if date_from > date_to:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La fecha inicial no puede ser posterior a la final.",
        )
    return date_from, date_to


@router.get("", response_model=PaymentListResponse)
def list_payments(
    db: DBSession,
    _: AdminOrTechnician,
    period: PaymentPeriod = "day",
    ref_date: date | None = Query(default=None, alias="date"),
    date_from: date | None = None,
    date_to: date | None = None,
    method: str | None = None,
    search: str | None = Query(default=None, max_length=100),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
):
    """
    Pagos de un periodo (día, semana, mes, trimestre, semestre, año o rango
    personalizado) con totales, desglose por método y listado paginado.
    Los pagos anulados no cuentan como recaudado.
    """
    start, end = _period_bounds(period, ref_date or datetime.now().date(), date_from, date_to)
    start_dt = datetime.combine(start, time.min)
    end_dt = datetime.combine(end, time.max)

    base = (
        db.query(ClientPayment)
        .filter(
            ClientPayment.payment_date >= start_dt,
            ClientPayment.payment_date <= end_dt,
            ClientPayment.status != "cancelled",
        )
    )
    if method:
        base = base.filter(ClientPayment.method == method)
    if search:
        base = base.join(Client, Client.id == ClientPayment.client_id).filter(
            Client.full_name.ilike(f"%{search.strip()}%")
        )

    totals = base.with_entities(
        func.coalesce(func.sum(ClientPayment.amount), 0), func.count(ClientPayment.id)
    ).one()

    breakdown: dict[str, float] = {"cash": 0.0, "transfer": 0.0, "card": 0.0, "deposit": 0.0}
    for m, amount in base.with_entities(
        ClientPayment.method, func.sum(ClientPayment.amount)
    ).group_by(ClientPayment.method).all():
        key = (m or "").lower()
        breakdown[key] = breakdown.get(key, 0.0) + float(amount or 0)

    rows = (
        base.order_by(ClientPayment.payment_date.desc(), ClientPayment.created_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )

    return {
        "period": period,
        "date_from": start,
        "date_to": end,
        "total_collected": float(totals[0]),
        "count": int(totals[1]),
        "breakdown": breakdown,
        "page": page,
        "page_size": page_size,
        "transactions": [PaymentResponse.model_validate(p) for p in rows],
    }


@router.get("/today")
def get_daily_cash(
    db: DBSession,
    _: AdminOrTechnician
):
    """
    Retorna el resumen financiero de la caja del día actual (pagos recibidos hoy).
    """
    today_start = datetime.combine(datetime.now().date(), time.min)
    today_end = datetime.combine(datetime.now().date(), time.max)
    
    # Consultar transacciones del día (un pago anulado ya no cuenta como recaudado)
    payments = (
        db.query(ClientPayment)
        .filter(
            ClientPayment.payment_date >= today_start, ClientPayment.payment_date <= today_end,
            ClientPayment.status != "cancelled",
        )
        .all()
    )

    # Desglose de totales por método
    total_collected = 0.0
    totals_by_method = {
        "cash": 0.0,
        "transfer": 0.0,
        "card": 0.0,
        "deposit": 0.0
    }

    serialized_payments = []
    for p in payments:
        amount = float(p.amount)
        total_collected += amount
        method = p.method.lower()
        if method in totals_by_method:
            totals_by_method[method] += amount
        else:
            totals_by_method[method] = totals_by_method.get(method, 0.0) + amount

        # Serializar manualmente para incluir computed fields
        serialized_payments.append(PaymentResponse.model_validate(p))

    return {
        "total_collected": total_collected,
        "breakdown": totals_by_method,
        "transactions": serialized_payments
    }


@router.get("/{payment_id}/receipt")
def get_payment_receipt(
    payment_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician
):
    """
    Genera y sirve para descarga el recibo en formato PDF del pago proporcionado.
    """
    payment = db.get(ClientPayment, payment_id)
    if not payment:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pago no encontrado"
        )
        
    # Cargar datos de la empresa para personalizar el PDF
    company = db.query(Company).first()
    system_settings = db.query(SystemSettings).first()
    fiscal_tax_rate = float(system_settings.fiscal_tax_rate) if system_settings else 0.0
    billing_price_mode = system_settings.billing_price_mode if system_settings else "included"

    try:
        pdf_buffer = generate_receipt_pdf(payment, company, fiscal_tax_rate, billing_price_mode)
        filename = f"recibo_{str(payment.id)[:8].upper()}.pdf"
        return Response(
            content=pdf_buffer.getvalue(),
            media_type="application/pdf",
            headers={
                "Content-Disposition": f"attachment; filename={filename}"
            }
        )
    except Exception as e:
        logger.error(f"Fallo al generar PDF del recibo: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al generar el recibo en PDF: {str(e)}"
        )
