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

    rows: list[list[str]] = []
    for c in clients:
        values = {
            "apellidos": c.last_name,
            "nombres": c.first_name,
            "cedula": c.cedula,
            "telefono": c.phone or "",
            "direccion": c.address,
            "email": c.email or "",
            "estado": "activo" if c.active else "inactivo",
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
