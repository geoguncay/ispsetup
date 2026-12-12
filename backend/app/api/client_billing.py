"""
Reporte de facturación del cliente para la pestaña Facturación del perfil:
resumen de cuenta, libro de movimientos con saldo corrido, serie mensual y aplicar saldo a favor.
"""
import uuid
from io import BytesIO
from dataclasses import asdict
from datetime import date, datetime, time
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field

from app.core import storage
from app.core.config import settings
from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.client_document import ClientDocument
from app.models.company import Company
from app.models.invoice import Invoice
from app.models.billing_ledger import ClientCreditMovement
from app.models.payment import ClientPayment
from app.models.payment_promise import PaymentPromise
from app.models.system_settings import SystemSettings
from app.schemas.billing_report import (
    ApplyCreditResult,
    BillingAuditEvent,
    BillingSummary,
    LedgerPage,
    MonthlyBillingPoint,
    PaymentPromiseOut,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_collections import (
    add_credit_note,
    add_manual_credit,
    create_promise,
    void_credit,
)
from app.services.billing_ledger import LedgerError, apply_credit, credit_balance, money
from app.services.billing_report import _promise_dict
from app.schemas.client_document import ClientDocumentResponse
from app.services.billing_documents import (
    build_statement,
    generate_invoice_pdf,
    generate_statement_pdf,
    generate_statement_xlsx,
    invoice_number,
)
from app.services.billing_report import billing_monthly, billing_summary, build_ledger, filter_ledger

router = APIRouter(prefix="/clients", tags=["client-billing"])

LedgerType = Literal["invoice", "payment", "credit", "event"]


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


# ── Documentos (Fase 4) ──────────────────────────────────────────────────────

PDF = "application/pdf"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _client_invoice_or_404(db, client_id: uuid.UUID, invoice_id: uuid.UUID) -> Invoice:
    invoice = db.get(Invoice, invoice_id)
    if not invoice or invoice.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Factura no encontrada para este cliente")
    return invoice


def render_statement(db, client: Client, date_from: date | None, date_to: date | None,
                     fmt: str) -> tuple[bytes, str, str]:
    """(contenido, nombre de archivo, tipo) del estado de cuenta."""
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="La fecha inicial no puede ser posterior a la final.")
    st = build_statement(db, client, date_from, date_to)
    company = db.query(Company).first()
    stamp = st.date_to.strftime("%Y%m%d")
    base = f"estado_cuenta_{client.cedula}_{stamp}"
    if fmt == "xlsx":
        return generate_statement_xlsx(st, company).getvalue(), f"{base}.xlsx", XLSX
    return generate_statement_pdf(st, company).getvalue(), f"{base}.pdf", PDF


def render_invoice(db, invoice: Invoice) -> tuple[bytes, str, str]:
    company = db.query(Company).first()
    return generate_invoice_pdf(invoice, company).getvalue(), f"factura_{invoice_number(invoice)}.pdf", PDF


def _download(content: bytes, filename: str, media_type: str) -> Response:
    return Response(content=content, media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/{client_id}/billing/statement")
def download_statement(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    format: Literal["pdf", "xlsx"] = "pdf",
):
    """Estado de cuenta del rango (sin `date_from`: desde el inicio) en PDF o Excel."""
    return _download(*render_statement(db, _client_or_404(db, client_id), date_from, date_to, format))


@router.get("/{client_id}/billing/invoices/{invoice_id}/pdf")
def download_client_invoice(client_id: uuid.UUID, invoice_id: uuid.UUID, db: DBSession, _: AdminOrTechnician):
    """Factura en PDF con sus líneas, impuestos y pagos aplicados."""
    return _download(*render_invoice(db, _client_invoice_or_404(db, client_id, invoice_id)))


class SaveBillingDocument(BaseModel):
    kind: Literal["invoice", "statement"]
    invoice_id: uuid.UUID | None = None
    date_from: date | None = None
    date_to: date | None = None
    format: Literal["pdf", "xlsx"] = "pdf"


@router.post("/{client_id}/billing/documents", response_model=ClientDocumentResponse,
             status_code=status.HTTP_201_CREATED)
def save_billing_document(
    client_id: uuid.UUID, payload: SaveBillingDocument, db: DBSession, current_user: AdminOrTechnician,
) -> ClientDocument:
    """Genera la factura o el estado de cuenta y lo guarda en Documentos del cliente."""
    client = _client_or_404(db, client_id)
    if payload.kind == "invoice":
        if not payload.invoice_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Indique la factura")
        content, filename, media_type = render_invoice(db, _client_invoice_or_404(db, client_id, payload.invoice_id))
    else:
        content, filename, media_type = render_statement(db, client, payload.date_from, payload.date_to,
                                                         payload.format)

    stored_path, size = storage.save_private_document(
        BytesIO(content), filename, owner_id=client_id,
        allowed_ext=(".pdf", ".xlsx"), max_bytes=settings.DOCUMENT_MAX_BYTES,
    )
    doc = ClientDocument(client_id=client_id, filename=filename, stored_path=stored_path,
                         content_type=media_type, size_bytes=size, uploaded_by=current_user.id)
    try:
        db.add(doc)
        db.commit()
    except Exception:
        db.rollback()
        storage.delete_private_document(stored_path)
        raise
    db.refresh(doc)
    log_event(
        db, AuditAction.UPLOAD_CLIENT_DOCUMENT,
        entity_type="Client", entity_id=client_id, entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Documento de facturación generado", filename=filename, size_bytes=size),
    )
    return doc


# ── Cobranza (Fase 5) ────────────────────────────────────────────────────────

class ManualCreditIn(BaseModel):
    amount: float = Field(gt=0, le=100000)
    description: str = Field(min_length=3, max_length=200)


class CreditNoteIn(BaseModel):
    amount: float = Field(gt=0, le=100000)
    reason: str = Field(min_length=3, max_length=200)


class CreditResult(BaseModel):
    movement_id: uuid.UUID
    amount: float
    credit_balance: float
    invoice_status: str | None = None
    invoice_balance_due: float | None = None


class PromiseIn(BaseModel):
    promised_date: date
    amount: float | None = Field(default=None, gt=0, le=100000)
    note: str | None = Field(default=None, max_length=200)


def _ledger_call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except LedgerError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.post("/{client_id}/billing/credits", response_model=CreditResult, status_code=status.HTTP_201_CREATED)
def add_client_credit(client_id: uuid.UUID, payload: ManualCreditIn, db: DBSession, current_user: AdminOnly):
    """Abono a favor manual (bonificación, compensación). Si el cliente usa crédito automático, se aplica ya."""
    client = _client_or_404(db, client_id)
    movement = _ledger_call(add_manual_credit, db, client, payload.amount, payload.description, user_id=current_user.id)
    db.commit()
    balance = credit_balance(db, client.id)
    log_event(
        db, AuditAction.ADD_CLIENT_CREDIT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Abono a favor registrado", amount=money(payload.amount),
                            description=payload.description, movement_id=movement.id),
    )
    return {"movement_id": movement.id, "amount": money(movement.amount), "credit_balance": balance}


@router.post("/{client_id}/billing/invoices/{invoice_id}/credit-note", response_model=CreditResult,
             status_code=status.HTTP_201_CREATED)
def create_credit_note(
    client_id: uuid.UUID, invoice_id: uuid.UUID, payload: CreditNoteIn, db: DBSession, current_user: AdminOnly,
):
    """Nota de crédito: descuento sobre una factura abierta, sin modificar su monto original."""
    client = _client_or_404(db, client_id)
    invoice = _client_invoice_or_404(db, client_id, invoice_id)
    movement = _ledger_call(add_credit_note, db, invoice, payload.amount, payload.reason, user_id=current_user.id)
    db.commit()
    db.refresh(invoice)
    log_event(
        db, AuditAction.CREATE_CREDIT_NOTE,
        entity_type="Invoice", entity_id=str(invoice.id), entity_name=f"Factura {invoice.period}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Nota de crédito emitida", amount=money(payload.amount), reason=payload.reason,
                            client=client.full_name),
    )
    return {"movement_id": movement.id, "amount": money(movement.amount),
            "credit_balance": credit_balance(db, client.id),
            "invoice_status": invoice.status, "invoice_balance_due": invoice.balance_due}


@router.post("/{client_id}/billing/credits/{movement_id}/void", response_model=CreditResult)
def void_client_credit(client_id: uuid.UUID, movement_id: uuid.UUID, db: DBSession, current_user: AdminOnly):
    """Anula un abono manual o una nota de crédito (queda tachado; se registra el reverso)."""
    client = _client_or_404(db, client_id)
    movement = db.get(ClientCreditMovement, movement_id)
    if movement is None or movement.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimiento no encontrado para este cliente")
    _ledger_call(void_credit, db, movement, user_id=current_user.id)
    db.commit()
    log_event(
        db, AuditAction.VOID_CLIENT_CREDIT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Abono o nota de crédito anulado", kind=movement.kind, amount=money(movement.amount),
                            description=movement.description),
    )
    invoice = movement.invoice
    return {"movement_id": movement.id, "amount": money(movement.amount),
            "credit_balance": credit_balance(db, client.id),
            "invoice_status": invoice.status if invoice else None,
            "invoice_balance_due": invoice.balance_due if invoice else None}


@router.post("/{client_id}/billing/promises", response_model=PaymentPromiseOut, status_code=status.HTTP_201_CREATED)
def create_payment_promise(client_id: uuid.UUID, payload: PromiseIn, db: DBSession, current_user: AdminOrTechnician):
    """Promesa de pago: mientras esté vigente, la suspensión automática por mora no suspende al cliente."""
    client = _client_or_404(db, client_id)
    cfg = db.query(SystemSettings).first() or SystemSettings()
    promise = _ledger_call(create_promise, db, client, payload.promised_date, cfg, amount=payload.amount,
                           note=payload.note, user_id=current_user.id)
    db.commit()
    db.refresh(promise)
    log_event(
        db, AuditAction.CREATE_PAYMENT_PROMISE,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Promesa de pago registrada", promised_date=payload.promised_date.isoformat(),
                            amount=payload.amount, note=payload.note),
    )
    return _promise_dict(promise)


@router.post("/{client_id}/billing/promises/{promise_id}/cancel", response_model=PaymentPromiseOut)
def cancel_payment_promise(client_id: uuid.UUID, promise_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician):
    """Retira una promesa de pago vigente: la suspensión automática vuelve a aplicar."""
    client = _client_or_404(db, client_id)
    promise = db.get(PaymentPromise, promise_id)
    if promise is None or promise.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Promesa no encontrada para este cliente")
    if promise.status != "active":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La promesa ya no está vigente.")
    promise.status = "cancelled"
    promise.resolved_at = datetime.now()
    db.commit()
    db.refresh(promise)
    log_event(
        db, AuditAction.CANCEL_PAYMENT_PROMISE,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Promesa de pago cancelada", promised_date=promise.promised_date.isoformat()),
    )
    return _promise_dict(promise)
