"""Consultas de reportes: utilidades y etiquetas compartidas."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy.orm import Session

from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site

METHOD_LABELS: dict[str, str] = {
    "cash": "Efectivo",
    "transfer": "Transferencia",
    "card": "Tarjeta",
    "deposit": "Depósito",
}


MEDIUM_LABELS: dict[str, str] = {
    "fiber": "Fibra óptica",
    "radio": "Radioenlace",
    "unspecified": "Sin especificar",
}


AGING_DEFS: tuple[tuple[str, str], ...] = (
    ("1_30", "1–30 días"),
    ("31_60", "31–60 días"),
    ("61_90", "61–90 días"),
    ("90_plus", "+90 días"),
)



def _aware(dt: datetime | None) -> datetime | None:
    """SQLite no aplica tz aunque la columna sea DateTime(timezone=True); asume UTC."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)



def _pct(part: float | int, total: float | int) -> float:
    if not total:
        return 0.0
    return round((float(part) / float(total)) * 100.0, 1)



def _period_label(dt: datetime, group_by: str) -> str:
    if group_by == "day":
        return dt.strftime("%Y-%m-%d")
    if group_by == "year":
        return f"{dt.year}"
    if group_by == "quarter":
        quarter = (dt.month - 1) // 3 + 1
        return f"{dt.year}-Q{quarter}"
    return f"{dt.year}-{dt.month:02d}"



def _next_month(dt: datetime) -> datetime:
    if dt.month == 12:
        return dt.replace(year=dt.year + 1, month=1)
    return dt.replace(month=dt.month + 1)



def _month_labels_between(date_from: datetime, date_to: datetime) -> list[str]:
    """Todas las etiquetas 'YYYY-MM' entre date_from y date_to (para no dejar huecos en la evolución)."""
    labels = []
    cursor = date_from.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    end = date_to
    while cursor <= end:
        labels.append(f"{cursor.year}-{cursor.month:02d}")
        cursor = _next_month(cursor)
    return labels



def _resolve_filter_labels(
    db: Session,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    method: str | None = None,
    medium: str | None = None,
    aging_bucket: str | None = None,
    client_status: str | None = None,
    has_promise: bool | None = None,
    search: str | None = None,
    health_level: str | None = None,
) -> dict[str, str]:
    labels: dict[str, str] = {}
    if site_id is not None:
        site = db.get(Site, site_id)
        labels["Sitio"] = site.name if site else str(site_id)
    if router_id is not None:
        router = db.get(Router, router_id)
        labels["Router"] = router.name if router else str(router_id)
    if plan_id is not None:
        plan = db.get(Plan, plan_id)
        labels["Plan"] = plan.name if plan else str(plan_id)
    if method:
        labels["Método"] = METHOD_LABELS.get(method, method)
    if medium:
        labels["Medio"] = MEDIUM_LABELS.get(medium, medium)
    if aging_bucket:
        aging_map = dict(AGING_DEFS)
        labels["Tramo mora"] = aging_map.get(aging_bucket, aging_bucket)
    if client_status:
        labels["Estado cliente"] = "Activos" if client_status == "active" else "Suspendidos"
    if has_promise is not None:
        labels["Promesa de pago"] = "Con promesa activa" if has_promise else "Sin promesa activa"
    if health_level:
        hl_map = {"good": "Buena", "fair": "Regular", "poor": "Crítica", "offline": "Fuera de línea"}
        labels["Salud"] = hl_map.get(health_level, health_level)
    if search and search.strip():
        labels["Búsqueda"] = search.strip()
    return labels
