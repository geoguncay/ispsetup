import type { HealthLevel } from '../../healthLevel'

/** Respuesta de GET /clients/{id}/stats (backend: app/services/client_stats.py). */

export type StatsRange = '7d' | '30d' | '90d' | '12m'

export interface StatusRounds {
  online: number
  offline: number
  suspended: number
  unknown: number
}

export interface AvailabilityPoint extends StatusRounds {
  bucket: string
  availability_pct: number | null
}

export interface Outage {
  started_at: string
  ended_at: string | null
  duration_seconds: number
  ongoing: boolean
  end_reason: 'online' | 'suspended' | null
}

export interface QualitySummary {
  latency_avg_ms: number | null
  latency_p95_ms: number | null
  latency_max_ms: number | null
  packet_loss_avg_pct: number | null
  jitter_avg_ms: number | null
  pings: number
}

export interface QualityPoint {
  bucket: string
  latency_avg_ms: number | null
  latency_p95_ms: number | null
  packet_loss_avg_pct: number | null
  jitter_avg_ms: number | null
}

export interface RadioDevice {
  ip: string
  vendor: string | null
  reachable: boolean | null
  samples: number
  signal_avg_dbm: number | null
  signal_min_dbm: number | null
  noise_avg_dbm: number | null
  snr_avg_db: number | null
  ccq_avg_pct: number | null
  tx_rate_avg_mbps: number | null
  rx_rate_avg_mbps: number | null
  weak_signal_pct: number | null
  series: Array<{ bucket: string; signal_avg_dbm: number | null; noise_avg_dbm: number | null; ccq_avg_pct: number | null }>
}

export interface HealthComponent {
  score: number
  weight: number
  reason: string
}

export type HealthKey = 'availability' | 'quality' | 'radio' | 'billing' | 'support'

export interface ClientStats {
  client_id: string
  period: { start: string; end: string; resolution_seconds: number }
  timezone: string
  plan: { name: string; download_mbps: number; upload_mbps: number } | null
  availability: {
    availability_pct: number | null
    coverage_pct: number | null
    rounds: StatusRounds
    previous_availability_pct: number | null
    outages: {
      count: number
      downtime_seconds: number
      longest_seconds: number | null
      mttr_seconds: number | null
      ongoing: Outage | null
      items: Outage[]
    }
    series: AvailabilityPoint[]
  }
  quality: QualitySummary & { previous: QualitySummary; series: QualityPoint[] }
  radio: { weak_signal_threshold_dbm: number; devices: RadioDevice[] }
  usage: {
    download_bytes: number
    upload_bytes: number
    daily_avg_bytes: number
    series: Array<{ bucket: string; download_bytes: number; upload_bytes: number }>
    heatmap: number[][]
    peak_download_bps: number | null
    p95_hourly_download_bps: number | null
    plan_download_bps: number | null
    saturated_hours: number | null
    saturation_threshold_pct: number
    hours_with_rates: number
  }
  billing: {
    invoiced_amount: number
    invoices_issued: number
    paid_amount: number
    payments: number
    on_time_pct: number | null
    invoices_measured: number
    avg_days_late: number | null
    open_debt: number
    overdue_debt: number
    overdue_invoices: number
    lifetime_paid: number
    months_as_client: number | null
    client_since: string | null
    preferred_method: string | null
  }
  support: {
    tickets: number
    tickets_by_status: Record<string, number>
    tickets_by_priority: Record<string, number>
    open_tickets: number
    avg_resolution_hours: number | null
    tickets_by_month: Array<{ month: string; count: number }>
    suspensions: number
    suspended_seconds: number
  }
  health: {
    score: number
    level: HealthLevel
    components: Partial<Record<HealthKey, HealthComponent>>
    missing: HealthKey[]
  }
  /** Alertas activas (ventanas fijas, no dependen del periodo), de más grave a menos. */
  alerts: HealthAlert[]
  /** Puntaje diario guardado dentro del periodo. */
  health_history: Array<{ day: string; score: number; level: HealthLevel; alert_count: number }>
}

export interface HealthAlert {
  code: string
  severity: 'critical' | 'warning'
  message: string
}

export type CompareMetric = 'availability_pct' | 'latency_avg_ms' | 'packet_loss_avg_pct' | 'signal_avg_dbm' | 'health_score'

export interface CompareGroup {
  id: string
  name: string
  /** Otros clientes del grupo (sin este). */
  clients: number
  metrics: Record<CompareMetric, { median: number | null; clients: number; pct_peers_better: number | null }>
}

/** GET /clients/{id}/stats/compare: el cliente frente a la mediana de su router y de su plan. */
export interface ClientCompare {
  period: { start: string; end: string; resolution_seconds: number }
  client: Record<CompareMetric, number | null>
  router: CompareGroup | null
  plan: CompareGroup | null
  findings: Array<{ scope: 'client' | 'node'; metric: CompareMetric; message: string }>
}
