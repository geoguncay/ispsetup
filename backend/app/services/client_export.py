"""
Exportación de clientes a Excel/CSV.

Los encabezados coinciden con los alias del importador (`ClientImportDialog`), de modo que un
archivo exportado se puede volver a importar sin mapear columnas. Router y plan van por nombre.
Las contraseñas PPPoE solo se incluyen si el llamador lo pide expresamente (el endpoint lo limita
a administradores y lo audita).
"""
import csv
import io
import re
import uuid
from collections.abc import Iterable
from datetime import date

from sqlalchemy.orm import Query, Session, joinedload

from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.router import Router

MAX_EXPORT_ROWS = 20000

BASIC_COLUMNS = [
    "apellidos", "nombres", "cedula", "telefono", "direccion", "email", "estado",
    "router", "plan", "tipo", "ip", "mac", "usuario_ppp", "medio",
]
FULL_EXTRA_COLUMNS = [
    "id", "latitud", "longitud", "inicio_facturacion", "dia_inicio_periodo", "tipo_facturacion", "creado",
    # Contrato (Fase 5): precio especial, promociones vigentes, instalación y permanencia.
    "precio_pactado", "precio_pactado_hasta", "promociones", "instalacion", "instalacion_fecha",
    "instalacion_monto", "instalacion_estado", "permanencia_hasta", "cargo_cancelacion_hoy",
]
PASSWORD_COLUMN = "contrasena_ppp"

_NUMERIC_LIKE = re.compile(r"[+\-]?[\d\s().-]+")


def apply_client_filters(
    query: Query,
    *,
    router_id: uuid.UUID | None = None,
    access_point_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    active: bool | None = None,
    access_method: str | None = None,
    medium: str | None = None,
    search: str | None = None,
    retired: bool | None = None,
) -> Query:
    """Filtros de la lista de clientes (los mismos para listar y exportar)."""
    if router_id:
        query = query.filter(Client.router_id == router_id)
    if access_point_id:
        query = query.filter(Client.access_point_id == access_point_id)
    if site_id:
        query = query.join(Router, Client.router_id == Router.id).filter(Router.site_id == site_id)
    if active is not None:
        query = query.filter(Client.active == active)
    if retired is not None:
        query = query.filter(Client.terminated_at.is_not(None) if retired else Client.terminated_at.is_(None))
    if access_method:
        query = query.filter(Client.access_method == access_method)
    if medium:
        query = query.filter(Client.medium == medium)
    if plan_id:
        query = query.join(ClientPlan, Client.id == ClientPlan.cliente_id).filter(
            ClientPlan.plan_id == plan_id, ClientPlan.estado == "activo"
        )
    if search:
        like = f"%{search}%"
        query = query.filter(
            Client.full_name.ilike(like) | Client.cedula.ilike(like) | Client.phone.ilike(like)
        )
    return query


def columns_for(detail: str, include_passwords: bool) -> list[str]:
    cols = list(BASIC_COLUMNS)
    if detail == "full":
        cols += FULL_EXTRA_COLUMNS
    if include_passwords:
        cols.append(PASSWORD_COLUMN)
    return cols


def _active_plan_names(db: Session, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    names: dict[uuid.UUID, str] = {}
    for i in range(0, len(client_ids), 1000):
        chunk = client_ids[i:i + 1000]
        rows = (
            db.query(ClientPlan.cliente_id, Plan.name)
            .join(Plan, Plan.id == ClientPlan.plan_id)
            .filter(ClientPlan.estado == "activo", ClientPlan.cliente_id.in_(chunk))
            .all()
        )
        for cid, name in rows:
            names[cid] = name
    return names


INSTALLATION_STATUS = {
    "pending": "pendiente", "charged": "facturada", "waived": "anulada", "terminated_early": "baja anticipada",
}


def _contract_terms(db: Session, clients: list[Client]) -> dict[uuid.UUID, dict[str, str]]:
    """Columnas de contrato de cada cliente: precio especial vigente, promociones activas, instalación más
    reciente y permanencia."""
    from app.models.client_discount import ClientDiscount
    from app.services.billing_cycle import _as_date, price_lock_active
    from app.services.contract import contracts_for

    today = date.today()
    ids = [c.id for c in clients]
    out: dict[uuid.UUID, dict[str, str]] = {cid: {} for cid in ids}
    for i in range(0, len(ids), 1000):
        chunk = ids[i:i + 1000]
        for cp in (
            db.query(ClientPlan)
            .filter(ClientPlan.cliente_id.in_(chunk), ClientPlan.estado == "activo", ClientPlan.agreed_price.is_not(None))
        ):
            if price_lock_active(cp.agreed_price, cp.price_locked_until, today):
                until = _as_date(cp.price_locked_until)
                out[cp.cliente_id].update(
                    precio_pactado=f"{float(cp.agreed_price):.2f}", precio_pactado_hasta=until.isoformat() if until else "",
                )
        names: dict[uuid.UUID, list[str]] = {}
        for cid, name in (
            db.query(ClientDiscount.client_id, ClientDiscount.name)
            .filter(ClientDiscount.client_id.in_(chunk), ClientDiscount.status == "active")
            .order_by(ClientDiscount.created_at)
        ):
            names.setdefault(cid, []).append(name)
        for cid, n in names.items():
            out[cid]["promociones"] = "; ".join(n)
    for cid, (contract, inst) in contracts_for(db, clients).items():
        if inst is not None:
            out[cid].update(
                instalacion=inst.name, instalacion_fecha=inst.installed_at.isoformat(),
                instalacion_monto=f"{float(inst.charged_amount):.2f}",
                instalacion_estado=INSTALLATION_STATUS.get(inst.status, inst.status),
            )
        if contract.in_commitment(today):
            out[cid].update(
                permanencia_hasta=contract.end.isoformat(),
                cargo_cancelacion_hoy=f"{contract.early_termination_fee(today):.2f}",
            )
    return out


def build_export_rows(
    db: Session, query: Query, detail: str, include_passwords: bool
) -> tuple[list[str], list[list[str]]]:
    clients = (
        query.options(joinedload(Client.router), joinedload(Client.static_ip), joinedload(Client.pppoe_secret))
        .order_by(Client.last_name, Client.first_name)
        .all()
    )
    plan_names = _active_plan_names(db, [c.id for c in clients])
    columns = columns_for(detail, include_passwords)
    terms = _contract_terms(db, clients) if detail == "full" else {}

    rows: list[list[str]] = []
    for c in clients:
        values = {
            "apellidos": c.last_name,
            "nombres": c.first_name,
            "cedula": c.cedula,
            "telefono": c.phone or "",
            "direccion": c.address,
            "email": c.email or "",
            "estado": "retirado" if c.terminated_at else ("activo" if c.active else "inactivo"),
            "router": c.router.name if c.router else "",
            "plan": plan_names.get(c.id, ""),
            "tipo": c.access_method,
            "ip": c.static_ip.ip if c.static_ip else "",
            "mac": (c.static_ip.mac or "") if c.static_ip else "",
            "usuario_ppp": c.pppoe_secret.ppp_username if c.pppoe_secret else "",
            "medio": c.medium,
            "id": str(c.id),
            "latitud": "" if c.latitude is None else repr(c.latitude),
            "longitud": "" if c.longitude is None else repr(c.longitude),
            "inicio_facturacion": c.billing_start.date().isoformat() if c.billing_start else "",
            "dia_inicio_periodo": str(c.billing_period_start_day or ""),
            "tipo_facturacion": c.billing_type or "",
            "creado": c.created_at.date().isoformat() if c.created_at else "",
            **terms.get(c.id, {}),
        }
        if include_passwords:
            try:
                values[PASSWORD_COLUMN] = decrypt_secret(c.pppoe_secret.ppp_password) if c.pppoe_secret else ""
            except Exception:
                values[PASSWORD_COLUMN] = ""
        rows.append([str(values.get(col, "") or "") for col in columns])
    return columns, rows


def _csv_safe(value: str) -> str:
    """Evita que Excel interprete el texto como fórmula al abrir el CSV."""
    if value.startswith(("=", "@")) or (value.startswith(("+", "-")) and not _NUMERIC_LIKE.fullmatch(value)):
        return "'" + value
    return value


def to_csv_bytes(columns: list[str], rows: Iterable[list[str]]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(columns)
    for row in rows:
        writer.writerow([_csv_safe(v) for v in row])
    return ("﻿" + buf.getvalue()).encode("utf-8")  # BOM: Excel respeta tildes y ñ


def to_xlsx_bytes(columns: list[str], rows: Iterable[list[str]]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Clientes"
    ws.append(columns)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    widths = [len(c) + 2 for c in columns]
    for row in rows:
        ws.append(row)
        for i, v in enumerate(row):
            widths[i] = min(max(widths[i], len(v) + 2), 50)
        for cell in ws[ws.max_row]:
            cell.data_type = "s"  # texto siempre: conserva ceros iniciales y no interpreta "=..." como fórmula
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
