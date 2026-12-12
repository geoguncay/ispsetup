"""
Schemas Pydantic v2 para el módulo de Reportes (Ingresos, Clientes, Consumo y Mora).
"""
import uuid
from datetime import datetime

from pydantic import BaseModel, Field

ReportGroupBy = str  # "day" | "month" | "quarter" | "year" — validado en la API


# ── Reporte de ingresos ────────────────────────────────────────────────────
class RevenuePeriodPoint(BaseModel):
    label: str                  # "2026-01-15", "2026-01", "2026-Q1", "2026"
    amount: float
    payments_count: int
    invoiced_amount: float = 0.0


class RevenueByPlan(BaseModel):
    plan_id: uuid.UUID | None
    plan_name: str
    amount: float
    payments_count: int
    share_pct: float = 0.0


class RevenueBySite(BaseModel):
    site_id: uuid.UUID | None
    site_name: str
    amount: float
    payments_count: int
    share_pct: float = 0.0


class RevenueByMethod(BaseModel):
    method: str
    label: str
    amount: float
    payments_count: int
    share_pct: float = 0.0


class RevenueByCollector(BaseModel):
    user_id: uuid.UUID | None
    user_name: str
    amount: float
    payments_count: int
    share_pct: float = 0.0


class RevenueReport(BaseModel):
    date_from: datetime
    date_to: datetime
    group_by: str
    total_amount: float
    total_payments: int
    total_invoiced: float = 0.0
    collection_rate_pct: float | None = None
    avg_ticket: float = 0.0
    arpu: float = 0.0
    active_clients_count: int = 0
    previous_period_amount: float = 0.0
    growth_pct: float | None = None
    by_period: list[RevenuePeriodPoint]
    by_plan: list[RevenueByPlan]
    by_site: list[RevenueBySite]
    by_method: list[RevenueByMethod] = Field(default_factory=list)
    by_collector: list[RevenueByCollector] = Field(default_factory=list)
    filters_applied: dict[str, str] = Field(default_factory=dict)


class RevenueDailyPoint(BaseModel):
    label: str                  # "2026-10-03"
    amount: float
    payments_count: int


class RevenueSlice(BaseModel):
    """Ingresos de una ventana de fechas (el período solo, o acumulado hasta su fin)."""
    date_from: datetime
    date_to: datetime
    total_amount: float
    total_payments: int
    by_plan: list[RevenueByPlan]
    by_site: list[RevenueBySite]
    by_method: list[RevenueByMethod] = Field(default_factory=list)
    series: list[RevenueDailyPoint]


class RevenuePeriodDetail(BaseModel):
    label: str
    group_by: str
    simple: RevenueSlice
    accumulated: RevenueSlice


# ── Reporte de clientes ─────────────────────────────────────────────────────
class ClientsMonthPoint(BaseModel):
    label: str                  # "2026-01"
    new_clients: int
    suspended_events: int
    churned_clients: int        # planes cancelados (ClientPlan.estado == "cancelado") en el mes
    reactivated_events: int = 0
    auto_suspended_events: int = 0
    manual_suspended_events: int = 0
    net_growth: int = 0


class ClientsByPlan(BaseModel):
    plan_id: uuid.UUID | None
    plan_name: str
    active_clients: int
    suspended_clients: int
    total_clients: int
    share_pct: float = 0.0
    mrr: float = 0.0


class ClientsByLocation(BaseModel):
    id: uuid.UUID | None
    name: str
    active_clients: int
    suspended_clients: int
    total_clients: int
    share_pct: float = 0.0


class ClientsByCategory(BaseModel):
    key: str
    label: str
    count: int
    share_pct: float = 0.0


class ClientsReport(BaseModel):
    date_from: datetime
    date_to: datetime
    total_clients: int
    active_clients: int
    suspended_clients: int
    online_clients: int = 0
    offline_clients: int = 0
    new_in_period: int = 0
    churned_in_period: int = 0
    reactivated_in_period: int = 0
    net_growth: int = 0
    churn_rate_pct: float = 0.0
    retention_rate_pct: float = 0.0
    estimated_mrr: float = 0.0
    evolution: list[ClientsMonthPoint]
    by_plan: list[ClientsByPlan] = Field(default_factory=list)
    by_site: list[ClientsByLocation] = Field(default_factory=list)
    by_router: list[ClientsByLocation] = Field(default_factory=list)
    by_medium: list[ClientsByCategory] = Field(default_factory=list)
    by_access_method: list[ClientsByCategory] = Field(default_factory=list)
    filters_applied: dict[str, str] = Field(default_factory=dict)


# ── Reporte de consumo ───────────────────────────────────────────────────────
class TopConsumerPoint(BaseModel):
    client_id: uuid.UUID
    client_name: str
    plan_name: str | None
    router_name: str | None = None
    rx_bytes: int = 0
    tx_bytes: int = 0
    total_bytes: int
    share_pct: float = 0.0
    peak_rate_bps: int = 0


class PlanAveragePoint(BaseModel):
    plan_id: uuid.UUID | None
    plan_name: str
    avg_bytes_per_client: int
    clients_count: int
    total_bytes: int = 0
    rx_bytes: int = 0
    tx_bytes: int = 0
    share_pct: float = 0.0


class PeakHourPoint(BaseModel):
    hour: int                   # 0-23 (en hora local si hay offset)
    total_bytes: int
    rx_bytes: int = 0
    tx_bytes: int = 0


class DailyConsumptionPoint(BaseModel):
    date: str                   # "YYYY-MM-DD"
    rx_bytes: int
    tx_bytes: int
    total_bytes: int


class RouterConsumptionPoint(BaseModel):
    router_id: uuid.UUID | None
    router_name: str
    site_name: str | None = None
    rx_bytes: int
    tx_bytes: int
    total_bytes: int
    clients_count: int
    share_pct: float = 0.0


class ConsumptionReport(BaseModel):
    date_from: datetime
    date_to: datetime
    total_bytes: int = 0
    total_rx_bytes: int = 0
    total_tx_bytes: int = 0
    active_consumers: int = 0
    avg_bytes_per_client: int = 0
    peak_hour: int | None = None
    top_consumers: list[TopConsumerPoint]
    by_plan: list[PlanAveragePoint]
    by_router: list[RouterConsumptionPoint] = Field(default_factory=list)
    peak_hours: list[PeakHourPoint]
    daily_trend: list[DailyConsumptionPoint] = Field(default_factory=list)
    filters_applied: dict[str, str] = Field(default_factory=dict)


# ── Reporte de mora ───────────────────────────────────────────────────────────
class OverdueAgingBucket(BaseModel):
    bucket: str                 # "1_30" | "31_60" | "61_90" | "90_plus"
    label: str
    invoices_count: int
    clients_count: int
    amount: float
    share_pct: float = 0.0


class OverdueInvoicePoint(BaseModel):
    invoice_id: uuid.UUID
    client_id: uuid.UUID
    client_name: str
    cedula: str | None = None
    phone: str | None = None
    client_active: bool = True
    plan_name: str | None
    site_name: str | None = None
    router_name: str | None = None
    period: str
    due_date: datetime
    days_overdue: int
    aging_bucket: str = "1_30"
    amount: float
    promise_status: str | None = None
    promise_date: str | None = None


class OverdueClientSummary(BaseModel):
    client_id: uuid.UUID
    client_name: str
    cedula: str | None = None
    phone: str | None = None
    client_active: bool = True
    plan_name: str | None = None
    site_name: str | None = None
    router_name: str | None = None
    invoices_count: int
    max_days_overdue: int
    oldest_due_date: datetime
    aging_bucket: str
    total_amount: float
    promise_status: str | None = None
    promise_date: str | None = None


class OverdueReport(BaseModel):
    generated_at: datetime
    total_amount: float
    total_invoices: int
    total_clients: int
    avg_days_overdue: float = 0.0
    suspended_clients_count: int = 0
    active_clients_count: int = 0
    promised_amount: float = 0.0
    promised_clients_count: int = 0
    overdue_rate_pct: float = 0.0
    aging: list[OverdueAgingBucket] = Field(default_factory=list)
    by_client: list[OverdueClientSummary] = Field(default_factory=list)
    items: list[OverdueInvoicePoint]
    filters_applied: dict[str, str] = Field(default_factory=dict)


# ── Reporte de salud de red y disponibilidad ─────────────────────────────────
class NetworkHealthDailyPoint(BaseModel):
    date: str                           # "YYYY-MM-DD"
    client_availability_pct: float | None = None
    router_uptime_pct: float | None = None
    outages_count: int = 0
    avg_latency_ms: float | None = None
    avg_packet_loss_pct: float | None = None


class RouterHealthPoint(BaseModel):
    router_id: uuid.UUID
    router_name: str
    site_name: str | None = None
    active_clients: int = 0
    online_clients: int = 0
    offline_clients: int = 0
    router_uptime_pct: float | None = None
    poll_ticks_total: int = 0
    poll_ticks_failed: int = 0
    avg_poll_ms: float | None = None
    client_availability_pct: float | None = None
    outages_count: int = 0
    avg_latency_ms: float | None = None
    avg_packet_loss_pct: float | None = None
    avg_cpu_pct: float | None = None
    max_cpu_pct: int | None = None
    avg_mem_pct: float | None = None
    max_temp_c: float | None = None


class AffectedClientPoint(BaseModel):
    client_id: uuid.UUID
    client_name: str
    plan_name: str | None = None
    router_name: str | None = None
    site_name: str | None = None
    online: bool | None = None
    offline_seconds: int | None = None
    mac_mismatch: bool = False
    health_score: float | None = None
    health_level: str | None = None     # "good" | "fair" | "poor"
    availability_pct: float | None = None
    outages_count: int = 0
    downtime_seconds: int = 0
    avg_latency_ms: float | None = None
    avg_packet_loss_pct: float | None = None
    alert_count: int = 0
    top_alert: str | None = None


class OutageEventPoint(BaseModel):
    outage_id: uuid.UUID
    client_id: uuid.UUID
    client_name: str
    router_name: str | None = None
    started_at: datetime
    ended_at: datetime | None = None
    duration_seconds: int
    end_reason: str | None = None       # "online" | "suspended" | None (en curso)
    ongoing: bool = False


class HealthLevelBucket(BaseModel):
    level: str                          # "good" | "fair" | "poor" | "unknown"
    label: str
    count: int
    share_pct: float = 0.0


class NetworkHealthReport(BaseModel):
    date_from: datetime
    date_to: datetime
    total_active_clients: int = 0
    online_clients: int = 0
    offline_clients: int = 0
    mac_mismatch_clients: int = 0
    client_availability_pct: float | None = None
    router_uptime_pct: float | None = None
    routers_monitored: int = 0
    avg_poll_ms: float | None = None
    total_outages: int = 0
    ongoing_outages: int = 0
    avg_outage_seconds: int = 0
    avg_latency_ms: float | None = None
    avg_packet_loss_pct: float | None = None
    avg_jitter_ms: float | None = None
    avg_health_score: float | None = None
    health_distribution: list[HealthLevelBucket] = Field(default_factory=list)
    daily_trend: list[NetworkHealthDailyPoint] = Field(default_factory=list)
    by_router: list[RouterHealthPoint] = Field(default_factory=list)
    affected_clients: list[AffectedClientPoint] = Field(default_factory=list)
    affected_clients_total: int = 0
    affected_page: int = 1
    affected_page_size: int = 10
    recent_outages: list[OutageEventPoint] = Field(default_factory=list)
    recent_outages_total: int = 0
    outages_page: int = 1
    outages_page_size: int = 10
    filters_applied: dict[str, str] = Field(default_factory=dict)
