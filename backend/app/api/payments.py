"""
Endpoints API para ClientPayment (Pagos)
"""
import logging
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.deps import AdminOnly, AdminOrTechnician, CurrentUser, DBSession
from app.core.security import decrypt_secret
from app.models.billing_ledger import PaymentAllocation
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.company import Company
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.payment import (
    CollectorSummary,
    PaymentCreate,
    PaymentListResponse,
    PaymentResponse,
)
from app.services import reconnection
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_collections import resolve_promises
from app.services.billing_ledger import LedgerError, allocate_payment, overdue_balance, void_payment
from app.services.cash_closing_export import (
    build_cash_closing_pdf,
    build_payments_csv,
    build_payments_xlsx,
    method_label,
)
from app.services.pdf_generator import generate_receipt_pdf
from app.services.router.address_list import unsuspend_ip_in_firewall
from app.services.router.pppoe import sync_pppoe_secret_in_router
from app.services.router.queue import toggle_client_queue

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/payments", tags=["payments"])


def _strip_tz(dt: datetime) -> datetime:
    """Normaliza a naive-UTC para poder comparar sin importar si `dt` trae zona horaria o no."""
    if dt.tzinfo is not None:
        return dt.astimezone(UTC).replace(tzinfo=None)
    return dt


def _reactivate_client(db: Session, client: Client, current_user) -> None:
    """Reactiva en la base y en MikroTik a un cliente suspendido y cierra su SuspensionLog abierto."""
    logger.info(f"Detectado cliente suspendido {client.full_name} ({client.id}). Procediendo a reactivación...")
    reconnection.charge_on_reactivation(db, client, reconnection.open_suspension(db, client), user=current_user)
    client.active = True

    suspended_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "suspendido")
        .first()
    )
    if suspended_plan:
        suspended_plan.estado = "activo"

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
            ) from e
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
            ) from e

    log = (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client.id, SuspensionLog.reactivated_at == None)  # noqa: E711
        .order_by(SuspensionLog.suspended_at.desc())
        .first()
    )
    if log:
        log.reactivated_at = datetime.now()
        log.user_id = current_user.id


@router.post("", response_model=PaymentResponse)
def create_payment(
    payment_in: PaymentCreate,
    db: DBSession,
    current_user: CurrentUser
) -> ClientPayment:
    """
    Registra un pago (total, parcial o abono a cuenta):
    - Se aplica primero a la factura indicada; lo que sobra va a las demás facturas abiertas si el
      cliente tiene "aplicar pagos automáticamente", y el resto queda como saldo a favor.
    - Sin factura (abono a cuenta) se reparte igual entre las facturas abiertas, o queda todo como
      saldo a favor.
    - Si el cliente está suspendido y ya no le queda saldo vencido, se reactiva en la base y en MikroTik.
    """
    invoice = None
    if payment_in.invoice_id is not None:
        invoice = db.get(Invoice, payment_in.invoice_id)
        if not invoice:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Factura no encontrada")
        if invoice.status == "paid":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La factura ya se encuentra pagada")
        if invoice.status == "cancelled":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La factura está anulada")
        if payment_in.client_id is not None and payment_in.client_id != invoice.client_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La factura no pertenece a ese cliente")
        client = invoice.client
    else:
        client = db.get(Client, payment_in.client_id)
        if not client:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    now = datetime.now()
    payment_date = payment_in.payment_date or now
    if _strip_tz(payment_date) > now:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La fecha de pago no puede ser futura.",
        )

    # payment_date puede ser anterior a hoy: el cobro real ocurrió antes de que se registre.
    payment = ClientPayment(
        client=client,
        amount=payment_in.amount,
        payment_date=payment_date,
        method=payment_in.method,
        status="completed",
        notes=payment_in.notes,
        user_id=current_user.id
    )
    db.add(payment)
    allocations, credit = allocate_payment(db, payment, client, target=invoice)
    db.flush()
    # Un pago puede cumplir la promesa de pago vigente.
    resolve_promises(db, client)

    client_was_reactivated = False
    # Un cliente dado de baja sigue pagando su deuda, pero no se reconecta.
    if not client.active and client.terminated_at is None and overdue_balance(db, client.id) <= 0:
        _reactivate_client(db, client, current_user)
        client_was_reactivated = True

    db.commit()
    db.refresh(payment)
    log_event(
        db, AuditAction.CREATE_PAYMENT,
        entity_type="Payment", entity_id=payment.id,
        entity_name=f"Pago · {client.full_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Pago registrado", client=client.full_name, invoice_id=payment.invoice_id,
            amount=payment.amount, method=payment.method,
            allocations=[{"invoice_id": str(a.invoice_id), "amount": float(a.amount)} for a in allocations],
            credit=credit, client_reactivated=client_was_reactivated,
        ),
    )
    return payment


@router.post("/{payment_id}/void", response_model=PaymentResponse)
def void_payment_endpoint(payment_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> ClientPayment:
    """
    Anula un pago: deja de contar en Caja y en sus facturas, que vuelven a quedar con saldo
    (pendientes, parciales o vencidas). El saldo a favor que generó se retira; si ya se usó en
    otra factura, la anulación se rechaza.
    """
    payment = db.get(ClientPayment, payment_id)
    if not payment:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pago no encontrado")
    try:
        affected = void_payment(db, payment, user_id=current_user.id)
    except LedgerError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e
    db.commit()
    db.refresh(payment)
    log_event(
        db, AuditAction.VOID_PAYMENT,
        entity_type="Payment", entity_id=payment.id,
        entity_name=f"Pago · {payment.client.full_name if payment.client else ''}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Pago anulado", amount=payment.amount, method=payment.method,
            invoices=[{"invoice_id": str(i.id), "period": i.period, "status": i.status} for i in affected],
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


def _build_payments_query(
    db: Session,
    *,
    start_dt: datetime,
    end_dt: datetime,
    method: str | None = None,
    user_id: uuid.UUID | None = None,
    search: str | None = None,
    include_voided: bool = False,
):
    q = db.query(ClientPayment).filter(
        ClientPayment.payment_date >= start_dt,
        ClientPayment.payment_date <= end_dt,
    )
    if not include_voided:
        q = q.filter(ClientPayment.status != "cancelled")
    if method:
        q = q.filter(ClientPayment.method == method)
    if user_id:
        q = q.filter(ClientPayment.user_id == user_id)
    if search and search.strip():
        term = f"%{search.strip()}%"
        q = q.join(Client, Client.id == ClientPayment.client_id).filter(
            or_(
                Client.full_name.ilike(term),
                Client.cedula.ilike(term),
                ClientPayment.notes.ilike(term),
            )
        )
    return q


def _eager_payment_options():
    return (
        joinedload(ClientPayment.client),
        joinedload(ClientPayment.user),
        selectinload(ClientPayment.allocations).joinedload(PaymentAllocation.invoice),
        selectinload(ClientPayment.credit_movements),
    )


def _compute_payment_aggregates(
    db: Session,
    *,
    start_dt: datetime,
    end_dt: datetime,
    method: str | None = None,
    user_id: uuid.UUID | None = None,
    search: str | None = None,
):
    active_q = _build_payments_query(
        db, start_dt=start_dt, end_dt=end_dt, method=method, user_id=user_id, search=search, include_voided=False,
    )
    totals = active_q.with_entities(
        func.coalesce(func.sum(ClientPayment.amount), 0),
        func.count(ClientPayment.id),
    ).one()

    voided_q = _build_payments_query(
        db, start_dt=start_dt, end_dt=end_dt, method=method, user_id=user_id, search=search, include_voided=True,
    ).filter(ClientPayment.status == "cancelled")
    voided_totals = voided_q.with_entities(
        func.coalesce(func.sum(ClientPayment.amount), 0),
        func.count(ClientPayment.id),
    ).one()

    breakdown: dict[str, float] = {"cash": 0.0, "transfer": 0.0, "card": 0.0, "deposit": 0.0}
    for m, amount in active_q.with_entities(
        ClientPayment.method, func.sum(ClientPayment.amount)
    ).group_by(ClientPayment.method).all():
        key = (m or "").lower()
        breakdown[key] = round(breakdown.get(key, 0.0) + float(amount or 0), 2)

    # Resumen por cobrador sobre el periodo/filtros (sin filtrar por user_id para mantener el selector completo).
    collectors_q = _build_payments_query(
        db, start_dt=start_dt, end_dt=end_dt, method=method, user_id=None, search=search, include_voided=False,
    )
    collector_rows = (
        collectors_q.outerjoin(User, User.id == ClientPayment.user_id)
        .with_entities(
            ClientPayment.user_id,
            User.name,
            func.coalesce(func.sum(ClientPayment.amount), 0),
            func.count(ClientPayment.id),
        )
        .group_by(ClientPayment.user_id, User.name)
        .order_by(func.sum(ClientPayment.amount).desc())
        .all()
    )
    collectors = [
        CollectorSummary(
            user_id=uid,
            user_name=uname or "Sistema",
            total=round(float(tot or 0), 2),
            count=int(cnt or 0),
        )
        for uid, uname, tot, cnt in collector_rows
    ]

    return (
        round(float(totals[0] or 0), 2),
        int(totals[1] or 0),
        int(voided_totals[1] or 0),
        round(float(voided_totals[0] or 0), 2),
        breakdown,
        collectors,
    )


def _catalog_method_labels(db: Session) -> dict[str, str]:
    cfg = db.query(SystemSettings).first()
    labels: dict[str, str] = {}
    if cfg and isinstance(cfg.payment_methods, list):
        for item in cfg.payment_methods:
            if isinstance(item, dict) and item.get("value") and item.get("label"):
                labels[str(item["value"]).lower()] = str(item["label"])
    return labels


@router.get("", response_model=PaymentListResponse)
def list_payments(
    db: DBSession,
    _: AdminOrTechnician,
    period: PaymentPeriod = "day",
    ref_date: date | None = Query(default=None, alias="date"),
    date_from: date | None = None,
    date_to: date | None = None,
    method: str | None = None,
    user_id: uuid.UUID | None = None,
    search: str | None = Query(default=None, max_length=100),
    include_voided: bool = False,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
):
    """
    Pagos de un periodo (día, semana, mes, trimestre, semestre, año o rango
    personalizado) con totales, desglose por método, resumen por cobrador y listado paginado.
    Los pagos anulados nunca cuentan como recaudado.
    """
    start, end = _period_bounds(period, ref_date or datetime.now().date(), date_from, date_to)
    start_dt = datetime.combine(start, time.min)
    end_dt = datetime.combine(end, time.max)

    total_collected, count, voided_count, voided_total, breakdown, collectors = _compute_payment_aggregates(
        db, start_dt=start_dt, end_dt=end_dt, method=method, user_id=user_id, search=search,
    )

    list_q = _build_payments_query(
        db,
        start_dt=start_dt,
        end_dt=end_dt,
        method=method,
        user_id=user_id,
        search=search,
        include_voided=include_voided,
    )
    rows = (
        list_q.options(*_eager_payment_options())
        .order_by(ClientPayment.payment_date.desc(), ClientPayment.created_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )

    return {
        "period": period,
        "date_from": start,
        "date_to": end,
        "total_collected": total_collected,
        "count": count,
        "voided_count": voided_count,
        "voided_total": voided_total,
        "breakdown": breakdown,
        "collectors": collectors,
        "page": page,
        "page_size": page_size,
        "transactions": [PaymentResponse.model_validate(p) for p in rows],
    }


@router.get("/export")
def export_payments(
    db: DBSession,
    _: AdminOrTechnician,
    format: Literal["pdf", "xlsx", "csv"] = "pdf",
    period: PaymentPeriod = "day",
    ref_date: date | None = Query(default=None, alias="date"),
    date_from: date | None = None,
    date_to: date | None = None,
    method: str | None = None,
    user_id: uuid.UUID | None = None,
    search: str | None = Query(default=None, max_length=100),
    include_voided: bool = False,
) -> Response:
    """Exporta el cierre de caja / listado de pagos del periodo en PDF, Excel (.xlsx) o CSV."""
    start, end = _period_bounds(period, ref_date or datetime.now().date(), date_from, date_to)
    start_dt = datetime.combine(start, time.min)
    end_dt = datetime.combine(end, time.max)

    total_collected, count, voided_count, voided_total, breakdown, collectors = _compute_payment_aggregates(
        db, start_dt=start_dt, end_dt=end_dt, method=method, user_id=user_id, search=search,
    )
    # Si se filtró por un cobrador específico, el resumen de cobradores del reporte refleja solo ese cobrador.
    export_collectors = [
        c.model_dump() for c in collectors if user_id is None or c.user_id == user_id
    ]

    list_q = _build_payments_query(
        db,
        start_dt=start_dt,
        end_dt=end_dt,
        method=method,
        user_id=user_id,
        search=search,
        include_voided=include_voided,
    )
    rows = (
        list_q.options(*_eager_payment_options())
        .order_by(ClientPayment.payment_date.desc(), ClientPayment.created_at.desc())
        .all()
    )

    cfg = db.query(SystemSettings).first()
    symbol = cfg.loc_currency_symbol if (cfg and cfg.loc_currency_symbol) else "$"
    catalog_labels = _catalog_method_labels(db)

    filter_parts = []
    if method:
        filter_parts.append(f"Método: {method_label(method, catalog_labels)}")
    if user_id:
        collector_obj = db.get(User, user_id)
        filter_parts.append(f"Cobrador: {collector_obj.name if collector_obj else str(user_id)}")
    if search and search.strip():
        filter_parts.append(f"Búsqueda: {search.strip()}")
    if include_voided:
        filter_parts.append("Incluye anulados")
    filter_label = " · ".join(filter_parts) if filter_parts else "Todos los cobros"

    tag = start.isoformat() if start == end else f"{start.isoformat()}_a_{end.isoformat()}"
    if format == "csv":
        content = build_payments_csv(rows, symbol, catalog_labels)
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="pagos_{tag}.csv"'},
        )
    if format == "xlsx":
        content = build_payments_xlsx(
            rows,
            date_from=start,
            date_to=end,
            total_collected=total_collected,
            count=count,
            voided_count=voided_count,
            voided_total=voided_total,
            breakdown=breakdown,
            collectors=export_collectors,
            symbol=symbol,
            filter_label=filter_label,
            catalog_labels=catalog_labels,
        )
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="cierre_caja_{tag}.xlsx"'},
        )

    company = db.query(Company).first()
    content = build_cash_closing_pdf(
        rows,
        company=company,
        date_from=start,
        date_to=end,
        total_collected=total_collected,
        count=count,
        voided_count=voided_count,
        voided_total=voided_total,
        breakdown=breakdown,
        collectors=export_collectors,
        symbol=symbol,
        filter_label=filter_label,
        catalog_labels=catalog_labels,
    )
    return Response(
        content=content,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="cierre_caja_{tag}.pdf"'},
    )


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

    try:
        pdf_buffer = generate_receipt_pdf(payment, company, fiscal_tax_rate)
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
        ) from e
