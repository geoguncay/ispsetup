"""
Endpoints API para el módulo de Reportes: ingresos, clientes, consumo y mora,
cada uno con su vista de datos (JSON) y export a PDF/Excel con filtros compartidos.
"""
import logging
import uuid
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, HTTPException, Query, Response, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.company import Company
from app.schemas.reports import (
    ClientsReport,
    ConsumptionReport,
    NetworkHealthReport,
    OverdueReport,
    RevenuePeriodDetail,
    RevenueReport,
)
from app.services.reports.excel_export import (
    generate_clients_excel,
    generate_consumption_excel,
    generate_network_health_excel,
    generate_overdue_excel,
    generate_revenue_excel,
)
from app.services.reports.pdf_export import (
    generate_clients_pdf,
    generate_consumption_pdf,
    generate_network_health_pdf,
    generate_overdue_pdf,
    generate_revenue_pdf,
)
from app.services.reports.queries import (
    get_clients_report,
    get_consumption_report,
    get_network_health_report,
    get_overdue_report,
    get_revenue_period_detail,
    get_revenue_report,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/reports", tags=["reports"])

_EXCEL_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_REVENUE_GROUP_PATTERN = "^(day|month|quarter|year)$"
_METHOD_PATTERN = "^(cash|transfer|card|deposit)$"
_MEDIUM_PATTERN = "^(fiber|radio|unspecified)$"
_AGING_PATTERN = "^(1_30|31_60|61_90|90_plus)$"
_CLIENT_STATUS_PATTERN = "^(active|suspended)$"
_HEALTH_LEVEL_PATTERN = "^(good|fair|poor|offline)$"


def _to_range(date_from: date | None, date_to: date | None, default_days: int) -> tuple[datetime, datetime]:
    """Convierte fechas (o nada) a un rango datetime UTC con límites inclusivos."""
    end = datetime.combine(date_to, time.max, tzinfo=UTC) if date_to else datetime.now(UTC)
    start = (
        datetime.combine(date_from, time.min, tzinfo=UTC)
        if date_from
        else end - timedelta(days=default_days)
    )
    if start > end:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="date_from no puede ser posterior a date_to",
        )
    return start, end


def _company(db: DBSession) -> Company | None:
    return db.query(Company).first()


def _attachment(buffer_bytes: bytes, media_type: str, filename: str) -> Response:
    return Response(
        content=buffer_bytes,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


def _dated_filename(prefix: str, start: datetime, end: datetime, ext: str) -> str:
    return f"{prefix}_{start.strftime('%Y-%m-%d')}_{end.strftime('%Y-%m-%d')}.{ext}"


# ── Ingresos ──────────────────────────────────────────────────────────────────
@router.get("/revenue", response_model=RevenueReport)
def revenue_report(
    db: DBSession,
    _: AdminOrTechnician,
    group_by: str = Query(default="month", pattern=_REVENUE_GROUP_PATTERN),
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = Query(default=None, pattern=_METHOD_PATTERN),
) -> RevenueReport:
    start, end = _to_range(date_from, date_to, default_days=365)
    return get_revenue_report(
        db, group_by, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )


@router.get("/revenue/period", response_model=RevenuePeriodDetail)
def revenue_period_detail(
    db: DBSession,
    _: AdminOrTechnician,
    label: str,
    group_by: str = Query(default="month", pattern=_REVENUE_GROUP_PATTERN),
    date_from: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = Query(default=None, pattern=_METHOD_PATTERN),
) -> RevenuePeriodDetail:
    """Ingresos de un período (simple) y acumulados desde el inicio del rango hasta su fin."""
    range_from, _end = _to_range(date_from, None, default_days=365)
    try:
        return get_revenue_period_detail(
            db, label, group_by, range_from,
            site_id=site_id, router_id=router_id, plan_id=plan_id, method=method,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/revenue/pdf")
def revenue_report_pdf(
    db: DBSession,
    _: AdminOrTechnician,
    group_by: str = Query(default="month", pattern=_REVENUE_GROUP_PATTERN),
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = Query(default=None, pattern=_METHOD_PATTERN),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=365)
    report = get_revenue_report(
        db, group_by, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )
    buffer = generate_revenue_pdf(report, _company(db))
    return _attachment(buffer.getvalue(), "application/pdf", _dated_filename("reporte_ingresos", start, end, "pdf"))


@router.get("/revenue/excel")
def revenue_report_excel(
    db: DBSession,
    _: AdminOrTechnician,
    group_by: str = Query(default="month", pattern=_REVENUE_GROUP_PATTERN),
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = Query(default=None, pattern=_METHOD_PATTERN),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=365)
    report = get_revenue_report(
        db, group_by, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, method=method
    )
    buffer = generate_revenue_excel(report)
    return _attachment(buffer.getvalue(), _EXCEL_MEDIA_TYPE, _dated_filename("reporte_ingresos", start, end, "xlsx"))


# ── Clientes ──────────────────────────────────────────────────────────────────
@router.get("/clients", response_model=ClientsReport)
def clients_report(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    medium: str | None = Query(default=None, pattern=_MEDIUM_PATTERN),
) -> ClientsReport:
    start, end = _to_range(date_from, date_to, default_days=180)
    return get_clients_report(db, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, medium=medium)


@router.get("/clients/pdf")
def clients_report_pdf(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    medium: str | None = Query(default=None, pattern=_MEDIUM_PATTERN),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=180)
    report = get_clients_report(db, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, medium=medium)
    buffer = generate_clients_pdf(report, _company(db))
    return _attachment(buffer.getvalue(), "application/pdf", _dated_filename("reporte_clientes", start, end, "pdf"))


@router.get("/clients/excel")
def clients_report_excel(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    medium: str | None = Query(default=None, pattern=_MEDIUM_PATTERN),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=180)
    report = get_clients_report(db, start, end, site_id=site_id, router_id=router_id, plan_id=plan_id, medium=medium)
    buffer = generate_clients_excel(report)
    return _attachment(buffer.getvalue(), _EXCEL_MEDIA_TYPE, _dated_filename("reporte_clientes", start, end, "xlsx"))


# ── Consumo ───────────────────────────────────────────────────────────────────
@router.get("/consumption", response_model=ConsumptionReport)
def consumption_report(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(default=10, ge=1, le=100),
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> ConsumptionReport:
    start, end = _to_range(date_from, date_to, default_days=30)
    return get_consumption_report(
        db,
        start,
        end,
        limit,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.get("/consumption/pdf")
def consumption_report_pdf(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(default=10, ge=1, le=100),
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=30)
    report = get_consumption_report(
        db,
        start,
        end,
        limit,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        tz_offset_minutes=tz_offset_minutes,
    )
    buffer = generate_consumption_pdf(report, _company(db))
    return _attachment(buffer.getvalue(), "application/pdf", _dated_filename("reporte_consumo", start, end, "pdf"))


@router.get("/consumption/excel")
def consumption_report_excel(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(default=10, ge=1, le=100),
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=30)
    report = get_consumption_report(
        db,
        start,
        end,
        limit,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        tz_offset_minutes=tz_offset_minutes,
    )
    buffer = generate_consumption_excel(report)
    return _attachment(buffer.getvalue(), _EXCEL_MEDIA_TYPE, _dated_filename("reporte_consumo", start, end, "xlsx"))


# ── Mora ──────────────────────────────────────────────────────────────────────
@router.get("/overdue", response_model=OverdueReport)
def overdue_report(
    db: DBSession,
    _: AdminOrTechnician,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    aging_bucket: str | None = Query(default=None, pattern=_AGING_PATTERN),
    client_status: str | None = Query(default=None, pattern=_CLIENT_STATUS_PATTERN),
    has_promise: bool | None = None,
    search: str | None = None,
) -> OverdueReport:
    return get_overdue_report(
        db,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        aging_bucket=aging_bucket,
        client_status=client_status,
        has_promise=has_promise,
        search=search,
    )


@router.get("/overdue/pdf")
def overdue_report_pdf(
    db: DBSession,
    _: AdminOrTechnician,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    aging_bucket: str | None = Query(default=None, pattern=_AGING_PATTERN),
    client_status: str | None = Query(default=None, pattern=_CLIENT_STATUS_PATTERN),
    has_promise: bool | None = None,
    search: str | None = None,
) -> Response:
    report = get_overdue_report(
        db,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        aging_bucket=aging_bucket,
        client_status=client_status,
        has_promise=has_promise,
        search=search,
    )
    buffer = generate_overdue_pdf(report, _company(db))
    today = report.generated_at.strftime("%Y-%m-%d")
    return _attachment(buffer.getvalue(), "application/pdf", f"reporte_mora_{today}.pdf")


@router.get("/overdue/excel")
def overdue_report_excel(
    db: DBSession,
    _: AdminOrTechnician,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    aging_bucket: str | None = Query(default=None, pattern=_AGING_PATTERN),
    client_status: str | None = Query(default=None, pattern=_CLIENT_STATUS_PATTERN),
    has_promise: bool | None = None,
    search: str | None = None,
) -> Response:
    report = get_overdue_report(
        db,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        aging_bucket=aging_bucket,
        client_status=client_status,
        has_promise=has_promise,
        search=search,
    )
    buffer = generate_overdue_excel(report)
    today = report.generated_at.strftime("%Y-%m-%d")
    return _attachment(buffer.getvalue(), _EXCEL_MEDIA_TYPE, f"reporte_mora_{today}.xlsx")


# ── Salud de red y disponibilidad ────────────────────────────────────────────
@router.get("/network-health", response_model=NetworkHealthReport)
def network_health_report(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    health_level: str | None = Query(default=None, pattern=_HEALTH_LEVEL_PATTERN),
    limit: int = Query(default=25, ge=5, le=100),
    affected_page: int = Query(default=1, ge=1),
    affected_page_size: int | None = Query(default=None, ge=5, le=100),
    outages_page: int = Query(default=1, ge=1),
    outages_page_size: int | None = Query(default=None, ge=5, le=100),
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> NetworkHealthReport:
    start, end = _to_range(date_from, date_to, default_days=30)
    return get_network_health_report(
        db,
        start,
        end,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        health_level=health_level,
        limit=limit,
        affected_page=affected_page,
        affected_page_size=affected_page_size,
        outages_page=outages_page,
        outages_page_size=outages_page_size,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.get("/network-health/pdf")
def network_health_report_pdf(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    health_level: str | None = Query(default=None, pattern=_HEALTH_LEVEL_PATTERN),
    limit: int = Query(default=25, ge=5, le=100),
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=30)
    report = get_network_health_report(
        db,
        start,
        end,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        health_level=health_level,
        limit=limit,
        tz_offset_minutes=tz_offset_minutes,
    )
    buffer = generate_network_health_pdf(report, _company(db))
    return _attachment(buffer.getvalue(), "application/pdf", _dated_filename("reporte_salud_red", start, end, "pdf"))


@router.get("/network-health/excel")
def network_health_report_excel(
    db: DBSession,
    _: AdminOrTechnician,
    date_from: date | None = None,
    date_to: date | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    health_level: str | None = Query(default=None, pattern=_HEALTH_LEVEL_PATTERN),
    limit: int = Query(default=25, ge=5, le=100),
    tz_offset_minutes: int | None = Query(default=None, ge=-720, le=840),
) -> Response:
    start, end = _to_range(date_from, date_to, default_days=30)
    report = get_network_health_report(
        db,
        start,
        end,
        site_id=site_id,
        router_id=router_id,
        plan_id=plan_id,
        health_level=health_level,
        limit=limit,
        tz_offset_minutes=tz_offset_minutes,
    )
    buffer = generate_network_health_excel(report)
    return _attachment(buffer.getvalue(), _EXCEL_MEDIA_TYPE, _dated_filename("reporte_salud_red", start, end, "xlsx"))


# ── Contratos: bajas, penalidades, permanencias y promociones que terminan ─────
def _contracts_range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    today = date.today()
    start, end = date_from or today.replace(day=1), date_to or today
    if start > end:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha inicial es posterior a la final.")
    return start, end


@router.get("/contracts")
def contracts_report(
    db: DBSession, _: AdminOrTechnician, date_from: date | None = None, date_to: date | None = None,
    horizon_days: int = Query(default=60, ge=1, le=365),
) -> dict:
    """Bajas del periodo (por defecto, el mes en curso) con su cargo por cancelación cobrado y exonerado,
    permanencias que vencen y promociones que terminan en los próximos `horizon_days`."""
    from app.services.reports.contracts import get_contracts_report

    start, end = _contracts_range(date_from, date_to)
    return get_contracts_report(db, start, end, horizon_days)


@router.get("/contracts/excel")
def contracts_report_excel(
    db: DBSession, _: AdminOrTechnician, date_from: date | None = None, date_to: date | None = None,
    horizon_days: int = Query(default=60, ge=1, le=365),
) -> Response:
    from app.services.reports.contracts import contracts_report_excel as build
    from app.services.reports.contracts import get_contracts_report

    start, end = _contracts_range(date_from, date_to)
    content = build(get_contracts_report(db, start, end, horizon_days))
    return _attachment(content, _EXCEL_MEDIA_TYPE, f"reporte_contratos_{start.isoformat()}_{end.isoformat()}.xlsx")
