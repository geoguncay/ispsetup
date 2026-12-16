"""
Endpoints API para Invoice (Facturas)
"""
import csv
import io
import logging
import re
import uuid
from datetime import date, datetime, time, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi import status as http_status
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from sqlalchemy import case, func, or_
from sqlalchemy.orm import joinedload, selectinload

from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.models.billing_ledger import PaymentAllocation
from app.models.client import Client
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.schemas.invoice import (
    InvoiceCreate,
    InvoiceEdit,
    InvoiceListResponse,
    InvoiceResponse,
    InvoiceSummaryStats,
    InvoiceVoid,
)
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.discounts import revert_invoice
from app.services.billing_ledger import (
    UNPAID_STATUSES,
    LedgerError,
    has_payment_allocations,
    on_invoice_created,
    recompute_invoice,
    release_invoice_credit,
    sync_items_with_amount,
)
from app.services.billing_ledger import (
    void_invoice as ledger_void_invoice,
)
from app.workers.billing import generate_monthly_invoices

PERIOD_PATTERN = r"^(0[1-9]|1[0-2])/\d{4}$"
VALID_INVOICE_STATUSES = ("pending", "partial", "paid", "overdue", "cancelled")
STATUS_LABELS_ES = {
    "pending": "Pendiente",
    "partial": "Parcial",
    "overdue": "Vencida",
    "paid": "Pagada",
    "cancelled": "Anulada",
}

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


def _period_sort_key(period: str) -> tuple[int, int]:
    try:
        mm, yyyy = period.split("/")
        return (int(yyyy), int(mm))
    except (ValueError, AttributeError):
        return (0, 0)


def _apply_invoice_filters(
    query,
    *,
    client_id: uuid.UUID | None = None,
    status: str | None = None,
    overdue: bool | None = None,
    period: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    router_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    search: str | None = None,
    need_client_join: bool = False,
):
    join_client = need_client_join or bool(router_id or site_id or (search and search.strip()))
    if join_client:
        query = query.join(Client, Client.id == Invoice.client_id)
    if site_id:
        query = query.join(Router, Router.id == Client.router_id).filter(Router.site_id == site_id)
    if router_id:
        query = query.filter(Client.router_id == router_id)
    if client_id:
        query = query.filter(Invoice.client_id == client_id)
    if status:
        if status not in VALID_INVOICE_STATUSES:
            raise HTTPException(
                status_code=http_status.HTTP_400_BAD_REQUEST,
                detail="Estado de factura inválido. Use: 'pending', 'partial', 'paid', 'overdue', 'cancelled'",
            )
        query = query.filter(Invoice.status == status)
    if overdue is not None:
        now = datetime.now()
        if overdue:
            query = query.filter(Invoice.status.in_(UNPAID_STATUSES), Invoice.due_date < now)
        else:
            query = query.filter((Invoice.status == "paid") | (Invoice.due_date >= now))
    if period and period.strip():
        query = query.filter(Invoice.period == period.strip())
    if date_from:
        query = query.filter(Invoice.issue_date >= datetime.combine(date_from, time.min))
    if date_to:
        query = query.filter(Invoice.issue_date <= datetime.combine(date_to, time.max))
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(
            or_(
                Client.full_name.ilike(term),
                Client.cedula.ilike(term),
                Invoice.concept.ilike(term),
                Invoice.period.ilike(term),
            )
        )
    return query


def _invoice_order_by(sort_by: str, sort_dir: str):
    balance_expr = case(
        (Invoice.status == "cancelled", 0.0),
        else_=func.coalesce(Invoice.amount, 0.0) - func.coalesce(Invoice.amount_paid, 0.0),
    )
    columns = {
        "issue_date": Invoice.issue_date,
        "due_date": Invoice.due_date,
        "amount": Invoice.amount,
        "balance_due": balance_expr,
        "client": Client.full_name,
    }
    col = columns.get(sort_by, Invoice.issue_date)
    primary = col.asc() if sort_dir == "asc" else col.desc()
    return (primary, Invoice.created_at.desc())


def _eager_invoice_options():
    return (
        joinedload(Invoice.client).joinedload(Client.router),
        joinedload(Invoice.plan),
        selectinload(Invoice.payments),
        selectinload(Invoice.items),
        selectinload(Invoice.allocations).joinedload(PaymentAllocation.payment),
        selectinload(Invoice.credit_movements),
    )


@router.get("/list", response_model=InvoiceListResponse)
def list_invoices_paginated(
    db: DBSession,
    _: AdminOrTechnician,
    client_id: uuid.UUID | None = None,
    status: str | None = None,
    overdue: bool | None = None,
    period: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    router_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    search: str | None = None,
    sort_by: Literal["issue_date", "due_date", "amount", "balance_due", "client"] = "issue_date",
    sort_dir: Literal["asc", "desc"] = "desc",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
) -> InvoiceListResponse:
    """
    Listado paginado de facturas con filtros en backend, ordenamiento,
    totales contables reales (incluyendo abonos parciales) y conteo por estado.
    """
    # Conteo por estado (sobre todos los filtros activos excepto `status`) para las pestañas.
    counts_q = _apply_invoice_filters(
        db.query(Invoice),
        client_id=client_id,
        status=None,
        overdue=overdue,
        period=period,
        date_from=date_from,
        date_to=date_to,
        router_id=router_id,
        site_id=site_id,
        search=search,
    )
    status_counts = {st: 0 for st in VALID_INVOICE_STATUSES}
    for st, cnt in counts_q.with_entities(Invoice.status, func.count(Invoice.id)).group_by(Invoice.status).all():
        if st in status_counts:
            status_counts[st] = int(cnt or 0)
    count_all = sum(status_counts.values())

    # Consulta filtrada principal (incluyendo `status`).
    filtered_q = _apply_invoice_filters(
        db.query(Invoice),
        client_id=client_id,
        status=status,
        overdue=overdue,
        period=period,
        date_from=date_from,
        date_to=date_to,
        router_id=router_id,
        site_id=site_id,
        search=search,
        need_client_join=(sort_by == "client"),
    )

    balance_expr = case(
        (Invoice.status == "cancelled", 0.0),
        else_=func.coalesce(Invoice.amount, 0.0) - func.coalesce(Invoice.amount_paid, 0.0),
    )
    agg = filtered_q.with_entities(
        func.count(Invoice.id),
        func.coalesce(func.sum(case((Invoice.status != "cancelled", 1), else_=0)), 0),
        func.coalesce(func.sum(case((Invoice.status != "cancelled", Invoice.amount), else_=0.0)), 0.0),
        func.coalesce(func.sum(case((Invoice.status != "cancelled", Invoice.amount_paid), else_=0.0)), 0.0),
        func.coalesce(func.sum(case((Invoice.status.in_(("pending", "partial")), balance_expr), else_=0.0)), 0.0),
        func.coalesce(func.sum(case((Invoice.status == "overdue", balance_expr), else_=0.0)), 0.0),
    ).one()

    total = int(agg[0] or 0)
    summary = InvoiceSummaryStats(
        total_count=total,
        billable_count=int(agg[1] or 0),
        total_billed=round(float(agg[2] or 0.0), 2),
        total_collected=round(float(agg[3] or 0.0), 2),
        total_pending=round(max(float(agg[4] or 0.0), 0.0), 2),
        total_overdue=round(max(float(agg[5] or 0.0), 0.0), 2),
        count_all=count_all,
        count_pending=status_counts["pending"],
        count_partial=status_counts["partial"],
        count_overdue=status_counts["overdue"],
        count_paid=status_counts["paid"],
        count_cancelled=status_counts["cancelled"],
    )

    rows = (
        filtered_q.options(*_eager_invoice_options())
        .order_by(*_invoice_order_by(sort_by, sort_dir))
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )

    raw_periods = [p for (p,) in db.query(Invoice.period).distinct().all() if p]
    periods = sorted(raw_periods, key=_period_sort_key, reverse=True)

    return InvoiceListResponse(
        items=[InvoiceResponse.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
        summary=summary,
        periods=periods,
    )


def _export_invoices_csv(rows: list[Invoice]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Periodo", "Cliente", "Cédula", "Router", "Plan / Concepto",
        "Emisión", "Vencimiento", "Estado", "Monto", "Pagado", "Saldo", "Motivo anulación",
    ])
    for inv in rows:
        concept = inv.concept or (inv.plan.name if inv.plan else "Sin plan")
        router_name = inv.client.router.name if (inv.client and inv.client.router) else ""
        writer.writerow([
            inv.period,
            inv.client.full_name if inv.client else "",
            inv.client.cedula if inv.client else "",
            router_name,
            concept,
            inv.issue_date.strftime("%Y-%m-%d") if inv.issue_date else "",
            inv.due_date.strftime("%Y-%m-%d") if inv.due_date else "",
            STATUS_LABELS_ES.get(inv.status, inv.status),
            f"{float(inv.amount or 0):.2f}",
            f"{float(inv.amount_paid or 0):.2f}",
            f"{float(inv.balance_due):.2f}",
            inv.cancel_reason or "",
        ])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def _export_invoices_xlsx(rows: list[Invoice], currency_symbol: str, filter_label: str) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Facturas"

    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    title_font = Font(bold=True, size=14, color="1E3A8A")
    sub_font = Font(italic=True, size=9, color="4B5563")
    total_fill = PatternFill(start_color="EEF2FF", end_color="EEF2FF", fill_type="solid")
    total_font = Font(bold=True, size=10, color="111827")
    alt_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    border = Border(
        left=Side(style="thin", color="E5E7EB"),
        right=Side(style="thin", color="E5E7EB"),
        top=Side(style="thin", color="E5E7EB"),
        bottom=Side(style="thin", color="E5E7EB"),
    )
    safe_sym = (currency_symbol or "$").replace('"', "")
    money_fmt = f'"{safe_sym}"#,##0.00'

    ws.cell(row=1, column=1, value="Listado de Facturas").font = title_font
    ws.cell(row=2, column=1, value=f"Generado: {datetime.now().strftime('%Y-%m-%d %H:%M')} · {filter_label}").font = sub_font

    headers = [
        "Periodo", "Cliente", "Cédula", "Router", "Plan / Concepto",
        "Emisión", "Vencimiento", "Estado", "Monto", "Pagado", "Saldo", "Motivo anulación",
    ]
    start_row = 4
    for col_idx, text in enumerate(headers, start=1):
        cell = ws.cell(row=start_row, column=col_idx, value=text)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="right" if col_idx in (9, 10, 11) else "left", vertical="center")
        cell.border = border
    ws.row_dimensions[start_row].height = 22

    row_num = start_row + 1
    for idx, inv in enumerate(rows):
        concept = inv.concept or (inv.plan.name if inv.plan else "Sin plan")
        router_name = inv.client.router.name if (inv.client and inv.client.router) else ""
        values = [
            inv.period,
            inv.client.full_name if inv.client else "",
            inv.client.cedula if inv.client else "",
            router_name,
            concept,
            inv.issue_date.strftime("%Y-%m-%d") if inv.issue_date else "",
            inv.due_date.strftime("%Y-%m-%d") if inv.due_date else "",
            STATUS_LABELS_ES.get(inv.status, inv.status),
            float(inv.amount or 0),
            float(inv.amount_paid or 0),
            float(inv.balance_due),
            inv.cancel_reason or "",
        ]
        for col_idx, val in enumerate(values, start=1):
            cell = ws.cell(row=row_num, column=col_idx, value=val)
            cell.border = border
            if idx % 2 == 1:
                cell.fill = alt_fill
            if col_idx in (9, 10, 11):
                cell.number_format = money_fmt
                cell.alignment = Alignment(horizontal="right")
        row_num += 1

    # Fila de totales (excluyendo anuladas)
    billable = [inv for inv in rows if inv.status != "cancelled"]
    tot_billed = round(sum(float(inv.amount or 0) for inv in billable), 2)
    tot_paid = round(sum(float(inv.amount_paid or 0) for inv in billable), 2)
    tot_balance = round(sum(float(inv.balance_due) for inv in billable), 2)
    ws.cell(row=row_num, column=1, value=f"Totales facturables ({len(billable)} de {len(rows)})").font = total_font
    for col_idx, total_val in ((9, tot_billed), (10, tot_paid), (11, tot_balance)):
        cell = ws.cell(row=row_num, column=col_idx, value=total_val)
        cell.number_format = money_fmt
        cell.alignment = Alignment(horizontal="right")
    for col_idx in range(1, len(headers) + 1):
        c = ws.cell(row=row_num, column=col_idx)
        c.fill = total_fill
        c.font = total_font
        c.border = border

    widths = [11, 28, 15, 18, 28, 13, 13, 12, 13, 13, 13, 24]
    for col_idx, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(col_idx)].width = width
    ws.freeze_panes = f"A{start_row + 1}"

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


@router.get("/export")
def export_invoices(
    db: DBSession,
    _: AdminOrTechnician,
    format: Literal["xlsx", "csv"] = "xlsx",
    client_id: uuid.UUID | None = None,
    status: str | None = None,
    overdue: bool | None = None,
    period: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    router_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    search: str | None = None,
    sort_by: Literal["issue_date", "due_date", "amount", "balance_due", "client"] = "issue_date",
    sort_dir: Literal["asc", "desc"] = "desc",
) -> Response:
    """Exporta las facturas filtradas a Excel (.xlsx) o CSV (.csv)."""
    q = _apply_invoice_filters(
        db.query(Invoice),
        client_id=client_id,
        status=status,
        overdue=overdue,
        period=period,
        date_from=date_from,
        date_to=date_to,
        router_id=router_id,
        site_id=site_id,
        search=search,
        need_client_join=(sort_by == "client"),
    )
    rows = (
        q.options(joinedload(Invoice.client).joinedload(Client.router), joinedload(Invoice.plan))
        .order_by(*_invoice_order_by(sort_by, sort_dir))
        .all()
    )

    tag = period.replace("/", "-") if period else datetime.now().strftime("%Y-%m-%d")
    if format == "csv":
        content = _export_invoices_csv(rows)
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="facturas_{tag}.csv"'},
        )

    cfg = db.query(SystemSettings).first()
    sym = cfg.loc_currency_symbol if (cfg and cfg.loc_currency_symbol) else "$"
    parts = []
    if period:
        parts.append(f"Periodo: {period}")
    if status:
        parts.append(f"Estado: {STATUS_LABELS_ES.get(status, status)}")
    if overdue:
        parts.append("Solo vencidas")
    if search:
        parts.append(f"Búsqueda: {search}")
    filter_label = " · ".join(parts) if parts else "Todos los registros"

    content = _export_invoices_xlsx(rows, sym, filter_label)
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="facturas_{tag}.xlsx"'},
    )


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
    revert_invoice(db, invoice)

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
