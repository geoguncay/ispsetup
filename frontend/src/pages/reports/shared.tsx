/**
 * Piezas compartidas del módulo de reportes: tipos, tema de gráficas, catálogos de
 * filtros, atajos de fechas, exportación PDF/Excel con notificaciones Toast y tarjetas KPI.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Receipt, Download, FileSpreadsheet, Loader2, Calendar, RotateCcw,
  TrendingUp, TrendingDown,
  ArrowLeft,
} from 'lucide-react'
import api from '@/services/api'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'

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

// ── Estilos compartidos de Tooltip (Recharts) ────────────────────────────────
export const TOOLTIP_STYLE = {
  contentStyle: {
    background: 'hsl(var(--popover))',
    border: '1px solid hsl(var(--border))',
    borderRadius: 8,
    fontSize: 12,
    color: 'hsl(var(--popover-foreground))',
  },
  labelStyle: { color: 'hsl(var(--popover-foreground))', fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: 'hsl(var(--popover-foreground))' },
  wrapperStyle: { zIndex: 50, outline: 'none' },
  cursor: { fill: 'rgba(100, 163, 184, 0.08)' },
}

// ── Formateadores ────────────────────────────────────────────────────────────
export function formatMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function formatRateBps(bps: number): string {
  if (!bps) return '0 bps'
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(0)} Kbps`
  return `${bps} bps`
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('es-EC', { day: '2-digit', month: 'short', year: 'numeric' })
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const sec = seconds % 60
  if (mins < 60) return sec ? `${mins}m ${sec}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins ? `${hours}h ${remMins}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours ? `${days}d ${remHours}h` : `${days}d`
}

// ── Catálogos para filtros (Sitios, Routers, Planes) ─────────────────────────
export interface CatalogOption {
  id: string
  name: string
  site_id?: string | null
}

export function useReportCatalogs() {
  const { data: sites = [] } = useQuery<CatalogOption[]>({
    queryKey: ['sites'],
    queryFn: async () => (await api.get('/sites')).data,
    staleTime: 5 * 60_000,
  })
  const { data: routers = [] } = useQuery<CatalogOption[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
    staleTime: 5 * 60_000,
  })
  const { data: plans = [] } = useQuery<CatalogOption[]>({
    queryKey: ['plans'],
    queryFn: async () => (await api.get('/plans')).data,
    staleTime: 5 * 60_000,
  })
  return { sites, routers, plans }
}

// ── Descarga de reportes PDF / Excel ─────────────────────────────────────────
async function downloadReport(reportType: ReportType, format: 'pdf' | 'excel', params: Record<string, string>) {
  const query = new URLSearchParams(params).toString()
  const response = await api.get(`/reports/${reportType}/${format}${query ? `?${query}` : ''}`, {
    responseType: 'blob',
  })
  const ext = format === 'pdf' ? 'pdf' : 'xlsx'
  const mime = format === 'pdf'
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

  let filename = `reporte_${reportType}.${ext}`
  const cd = response.headers?.['content-disposition'] as string | undefined
  if (cd) {
    const match = cd.match(/filename="?([^";\s]+)"?/i)
    if (match?.[1]) filename = match[1]
  }

  const blob = new Blob([response.data], { type: mime })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}

export function ExportButtons({
  reportType,
  params,
  disabled = false,
  compact = false,
}: {
  reportType: ReportType
  params: Record<string, string>
  disabled?: boolean
  compact?: boolean
}) {
  const [loading, setLoading] = useState<'pdf' | 'excel' | null>(null)
  const { toasts, addToast, removeToast } = useToast()

  const handle = async (format: 'pdf' | 'excel') => {
    setLoading(format)
    try {
      await downloadReport(reportType, format, params)
      addToast(`Archivo ${format === 'pdf' ? 'PDF' : 'Excel'} descargado correctamente.`, 'success', 3000)
    } catch {
      addToast('No se pudo generar el archivo del reporte. Verifica los filtros e inténtalo de nuevo.', 'error', 5000)
    } finally {
      setLoading(null)
    }
  }

  const btnCls = compact ? 'btn-secondary !py-1.5 !px-2.5 text-xs' : 'btn-secondary text-xs sm:text-sm'

  return (
    <>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => handle('pdf')}
          disabled={disabled || loading !== null}
          className={btnCls}
        >
          {loading === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          <span>PDF</span>
        </button>
        <button
          type="button"
          onClick={() => handle('excel')}
          disabled={disabled || loading !== null}
          className={btnCls}
        >
          {loading === 'excel' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
          <span>Excel</span>
        </button>
      </div>
      <ToastContainer toasts={toasts} onClose={removeToast} />
    </>
  )
}

// ── Presets y selector de rango de fechas ────────────────────────────────────
function isoDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export interface DatePreset {
  id: string
  label: string
  range: () => [string, string]
}

export const DATE_PRESETS: DatePreset[] = [
  {
    id: 'today',
    label: 'Hoy',
    range: () => {
      const t = isoDate(new Date())
      return [t, t]
    },
  },
  {
    id: '7d',
    label: '7 días',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setDate(end.getDate() - 6)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: '30d',
    label: '30 días',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setDate(end.getDate() - 29)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: 'this_month',
    label: 'Este mes',
    range: () => {
      const now = new Date()
      return [isoDate(new Date(now.getFullYear(), now.getMonth(), 1)), isoDate(now)]
    },
  },
  {
    id: 'last_month',
    label: 'Mes pasado',
    range: () => {
      const now = new Date()
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const end = new Date(now.getFullYear(), now.getMonth(), 0)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: '3m',
    label: '3 meses',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setMonth(end.getMonth() - 3)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: 'this_year',
    label: 'Este año',
    range: () => {
      const now = new Date()
      return [isoDate(new Date(now.getFullYear(), 0, 1)), isoDate(now)]
    },
  },
]

export function DateRangeFilters({
  dateFrom,
  dateTo,
  onFrom,
  onTo,
  presets = ['7d', '30d', 'this_month', 'last_month', '3m', 'this_year'],
}: {
  dateFrom: string
  dateTo: string
  onFrom: (v: string) => void
  onTo: (v: string) => void
  presets?: string[]
}) {
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)
  const visiblePresets = DATE_PRESETS.filter((p) => presets.includes(p.id))

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
          <input
            type="date"
            value={dateFrom}
            max={dateTo || undefined}
            onChange={(e) => onFrom(e.target.value)}
            className="input-field !py-1.5 text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
          <input
            type="date"
            value={dateTo}
            min={dateFrom || undefined}
            onChange={(e) => onTo(e.target.value)}
            className="input-field !py-1.5 text-xs"
          />
        </div>
        {(dateFrom || dateTo) && (
          <button
            type="button"
            onClick={() => { onFrom(''); onTo('') }}
            className="btn-secondary !py-1.5 !px-2.5 text-xs"
            title="Restablecer rango por defecto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {visiblePresets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {visiblePresets.map((preset) => {
            const [pFrom, pTo] = preset.range()
            const active = dateFrom === pFrom && dateTo === pTo
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => { onFrom(pFrom); onTo(pTo) }}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                    : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
      )}

      {invalidRange && (
        <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
      )}
    </div>
  )
}

// ── Tarjeta KPI ──────────────────────────────────────────────────────────────
export function KpiCard({
  label,
  value,
  icon: Icon,
  accent,
  sublabel,
  trend,
}: {
  label: string
  value: string
  icon: typeof Receipt
  accent?: string
  sublabel?: string
  trend?: { value: number | null; suffix?: string }
}) {
  const trendVal = trend?.value
  return (
    <div className="glass-card p-4 flex flex-col justify-between">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground min-w-0">
          <Icon className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate">{label}</span>
        </div>
        {trendVal !== undefined && trendVal !== null && (
          <span
            className={`inline-flex items-center gap-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded-md ${
              trendVal >= 0
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-red-500/15 text-red-400'
            }`}
          >
            {trendVal >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {trendVal >= 0 ? '+' : ''}{trendVal.toFixed(1)}%
          </span>
        )}
      </div>
      <div className={`text-lg sm:text-xl font-bold mt-1.5 font-mono ${accent ?? 'text-foreground'}`}>
        {value}
      </div>
      {sublabel && (
        <p className="text-[11px] text-muted-foreground mt-1 truncate">{sublabel}</p>
      )}
    </div>
  )
}

// ── Barra de participación % ─────────────────────────────────────────────────
export function ShareBar({ pct, color = 'bg-brand-500' }: { pct: number; color?: string }) {
  const clamped = Math.max(0, Math.min(100, pct))
  return (
    <div className="flex items-center gap-2 justify-end min-w-[90px]">
      <div className="w-14 h-1.5 bg-secondary/40 rounded-full overflow-hidden hidden sm:block">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${clamped}%` }} />
      </div>
      <span className="font-mono text-xs text-muted-foreground w-10 text-right">{pct.toFixed(1)}%</span>
    </div>
  )
}

// ── Encabezado de reporte ────────────────────────────────────────────────────
export function ReportHeader({
  title,
  description,
  icon: Icon,
  periodLabel,
  actions,
}: {
  title: string
  description: string
  icon: typeof Receipt
  periodLabel?: string
  actions?: React.ReactNode
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div>
        {/* Botón de retroceso a la página principal de los reportes */}
        <button
          type="button"
          onClick={() => window.history.back()}
          aria-label="Volver a Reportes"
          title="Volver a Reportes"
          className="btn-secondary text-xs py-1.5 my-3 hover:text-brand-400 transition-colors"
        >
          <ArrowLeft className="w-4 h-4 text-brand-400" />
          Reportes
        </button>
        <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
          <Icon className="w-5 h-5 text-brand-400" /> {title}
        </h1>
        {description && <p className="text-muted-foreground text-xs mt-1">{description}</p>}
        {periodLabel && (
          <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground bg-secondary/30 border border-border/50 rounded-md px-2 py-0.5 mt-1.5">
            <Calendar className="w-3 h-3 text-brand-400" />
            <span>{periodLabel}</span>
          </div>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 self-start sm:self-center">{actions}</div>}
    </div>
  )
}
