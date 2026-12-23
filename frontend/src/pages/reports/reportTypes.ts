/**
 * Tipos de los reportes (ingresos, clientes, consumo, morosidad y salud de red).
 */
export type ReportType = 'revenue' | 'clients' | 'consumption' | 'overdue' | 'network-health'

// ── Tipos (mirror de backend/app/schemas/reports.py) ──────────────────────────
export interface RevenuePeriodPoint {
  label: string
  amount: number
  payments_count: number
  invoiced_amount: number
}
export interface RevenueByPlan {
  plan_id: string | null
  plan_name: string
  amount: number
  payments_count: number
  share_pct: number
}
export interface RevenueBySite {
  site_id: string | null
  site_name: string
  amount: number
  payments_count: number
  share_pct: number
}
export interface RevenueByMethod {
  method: string
  label: string
  amount: number
  payments_count: number
  share_pct: number
}
export interface RevenueByCollector {
  user_id: string | null
  user_name: string
  amount: number
  payments_count: number
  share_pct: number
}
export interface RevenueReport {
  date_from: string
  date_to: string
  group_by: string
  total_amount: number
  total_payments: number
  total_invoiced: number
  collection_rate_pct: number | null
  avg_ticket: number
  arpu: number
  active_clients_count: number
  previous_period_amount: number
  growth_pct: number | null
  by_period: RevenuePeriodPoint[]
  by_plan: RevenueByPlan[]
  by_site: RevenueBySite[]
  by_method: RevenueByMethod[]
  by_collector: RevenueByCollector[]
  filters_applied: Record<string, string>
}

export interface RevenueSlice {
  date_from: string
  date_to: string
  total_amount: number
  total_payments: number
  by_plan: RevenueByPlan[]
  by_site: RevenueBySite[]
  by_method: RevenueByMethod[]
  series: { label: string; amount: number; payments_count: number }[]
}
export interface RevenuePeriodDetail {
  label: string
  group_by: string
  simple: RevenueSlice
  accumulated: RevenueSlice
}

export interface ClientsMonthPoint {
  label: string
  new_clients: number
  suspended_events: number
  churned_clients: number
  reactivated_events: number
  auto_suspended_events: number
  manual_suspended_events: number
  net_growth: number
}
export interface ClientsByPlan {
  plan_id: string | null
  plan_name: string
  active_clients: number
  suspended_clients: number
  total_clients: number
  share_pct: number
  mrr: number
}
export interface ClientsByLocation {
  id: string | null
  name: string
  active_clients: number
  suspended_clients: number
  total_clients: number
  share_pct: number
}
export interface ClientsByCategory {
  key: string
  label: string
  count: number
  share_pct: number
}
export interface ClientsReport {
  date_from: string
  date_to: string
  total_clients: number
  active_clients: number
  suspended_clients: number
  online_clients: number
  offline_clients: number
  new_in_period: number
  churned_in_period: number
  reactivated_in_period: number
  net_growth: number
  churn_rate_pct: number
  retention_rate_pct: number
  estimated_mrr: number
  evolution: ClientsMonthPoint[]
  by_plan: ClientsByPlan[]
  by_site: ClientsByLocation[]
  by_router: ClientsByLocation[]
  by_medium: ClientsByCategory[]
  by_access_method: ClientsByCategory[]
  filters_applied: Record<string, string>
}

export interface TopConsumerPoint {
  client_id: string
  client_name: string
  plan_name: string | null
  router_name: string | null
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
  share_pct: number
  peak_rate_bps: number
}
export interface PlanAveragePoint {
  plan_id: string | null
  plan_name: string
  avg_bytes_per_client: number
  clients_count: number
  total_bytes: number
  rx_bytes: number
  tx_bytes: number
  share_pct: number
}
export interface PeakHourPoint {
  hour: number
  total_bytes: number
  rx_bytes: number
  tx_bytes: number
}
export interface DailyConsumptionPoint {
  date: string
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
}
export interface RouterConsumptionPoint {
  router_id: string | null
  router_name: string
  site_name: string | null
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
  clients_count: number
  share_pct: number
}
export interface ConsumptionReport {
  date_from: string
  date_to: string
  total_bytes: number
  total_rx_bytes: number
  total_tx_bytes: number
  active_consumers: number
  avg_bytes_per_client: number
  peak_hour: number | null
  top_consumers: TopConsumerPoint[]
  by_plan: PlanAveragePoint[]
  by_router: RouterConsumptionPoint[]
  peak_hours: PeakHourPoint[]
  daily_trend: DailyConsumptionPoint[]
  filters_applied: Record<string, string>
}

export interface OverdueAgingBucket {
  bucket: string
  label: string
  invoices_count: number
  clients_count: number
  amount: number
  share_pct: number
}
export interface OverdueInvoicePoint {
  invoice_id: string
  client_id: string
  client_name: string
  cedula: string | null
  phone: string | null
  client_active: boolean
  plan_name: string | null
  site_name: string | null
  router_name: string | null
  period: string
  due_date: string
  days_overdue: number
  aging_bucket: string
  amount: number
  promise_status: 'active' | 'broken' | null
  promise_date: string | null
}
export interface OverdueClientSummary {
  client_id: string
  client_name: string
  cedula: string | null
  phone: string | null
  client_active: boolean
  plan_name: string | null
  site_name: string | null
  router_name: string | null
  invoices_count: number
  max_days_overdue: number
  oldest_due_date: string
  aging_bucket: string
  total_amount: number
  promise_status: 'active' | 'broken' | null
  promise_date: string | null
}
export interface OverdueReport {
  generated_at: string
  total_amount: number
  total_invoices: number
  total_clients: number
  avg_days_overdue: number
  suspended_clients_count: number
  active_clients_count: number
  promised_amount: number
  promised_clients_count: number
  overdue_rate_pct: number
  aging: OverdueAgingBucket[]
  by_client: OverdueClientSummary[]
  items: OverdueInvoicePoint[]
  filters_applied: Record<string, string>
}

export interface NetworkHealthDailyPoint {
  date: string
  client_availability_pct: number | null
  router_uptime_pct: number | null
  outages_count: number
  avg_latency_ms: number | null
  avg_packet_loss_pct: number | null
}
export interface RouterHealthPoint {
  router_id: string
  router_name: string
  site_name: string | null
  active_clients: number
  online_clients: number
  offline_clients: number
  router_uptime_pct: number | null
  poll_ticks_total: number
  poll_ticks_failed: number
  avg_poll_ms: number | null
  client_availability_pct: number | null
  outages_count: number
  avg_latency_ms: number | null
  avg_packet_loss_pct: number | null
  avg_cpu_pct: number | null
  max_cpu_pct: number | null
  avg_mem_pct: number | null
  max_temp_c: number | null
}
export interface AffectedClientPoint {
  client_id: string
  client_name: string
  plan_name: string | null
  router_name: string | null
  site_name: string | null
  online: boolean | null
  offline_seconds: number | null
  mac_mismatch: boolean
  health_score: number | null
  health_level: 'good' | 'fair' | 'poor' | null
  availability_pct: number | null
  outages_count: number
  downtime_seconds: number
  avg_latency_ms: number | null
  avg_packet_loss_pct: number | null
  alert_count: number
  top_alert: string | null
}
export interface OutageEventPoint {
  outage_id: string
  client_id: string
  client_name: string
  router_name: string | null
  started_at: string
  ended_at: string | null
  duration_seconds: number
  end_reason: string | null
  ongoing: boolean
}
export interface HealthLevelBucket {
  level: string
  label: string
  count: number
  share_pct: number
}
export interface NetworkHealthReport {
  date_from: string
  date_to: string
  total_active_clients: number
  online_clients: number
  offline_clients: number
  mac_mismatch_clients: number
  client_availability_pct: number | null
  router_uptime_pct: number | null
  routers_monitored: number
  avg_poll_ms: number | null
  total_outages: number
  ongoing_outages: number
  avg_outage_seconds: number
  avg_latency_ms: number | null
  avg_packet_loss_pct: number | null
  avg_jitter_ms: number | null
  avg_health_score: number | null
  health_distribution: HealthLevelBucket[]
  daily_trend: NetworkHealthDailyPoint[]
  by_router: RouterHealthPoint[]
  affected_clients: AffectedClientPoint[]
  affected_clients_total: number
  affected_page: number
  affected_page_size: number
  recent_outages: OutageEventPoint[]
  recent_outages_total: number
  outages_page: number
  outages_page_size: number
  filters_applied: Record<string, string>
}
