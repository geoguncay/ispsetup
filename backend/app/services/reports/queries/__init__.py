"""Consultas de agregación de reportes, un módulo por reporte.

Reexporta los nombres de cada módulo para mantener los imports existentes.
"""

from app.services.reports.queries._common import (
    AGING_DEFS,
    MEDIUM_LABELS,
    METHOD_LABELS,
    _aware,
    _month_labels_between,
    _next_month,
    _pct,
    _period_label,
    _resolve_filter_labels,
)
from app.services.reports.queries.clients import (
    ACCESS_METHOD_LABELS,
    get_clients_report,
)
from app.services.reports.queries.consumption import (
    _build_consumption_report,
    _filtered_consumption_client_ids,
    get_consumption_report,
)
from app.services.reports.queries.network_health import (
    HEALTH_LEVEL_DEFS,
    _presence_hourly_rows,
    get_network_health_report,
)
from app.services.reports.queries.overdue import (
    _aging_bucket_for,
    get_overdue_report,
)
from app.services.reports.queries.revenue import (
    GROUP_BY_VALUES,
    _collect_revenue_entries,
    _period_bounds,
    _revenue_slice,
    get_revenue_period_detail,
    get_revenue_report,
)

__all__ = [
    "ACCESS_METHOD_LABELS",
    "AGING_DEFS",
    "GROUP_BY_VALUES",
    "HEALTH_LEVEL_DEFS",
    "MEDIUM_LABELS",
    "METHOD_LABELS",
    "_aging_bucket_for",
    "_aware",
    "_build_consumption_report",
    "_collect_revenue_entries",
    "_filtered_consumption_client_ids",
    "_month_labels_between",
    "_next_month",
    "_pct",
    "_period_bounds",
    "_period_label",
    "_presence_hourly_rows",
    "_resolve_filter_labels",
    "_revenue_slice",
    "get_clients_report",
    "get_consumption_report",
    "get_network_health_report",
    "get_overdue_report",
    "get_revenue_period_detail",
    "get_revenue_report",
]
