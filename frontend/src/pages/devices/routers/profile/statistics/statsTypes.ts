export type StatsPeriod = '1h' | '24h' | '7d' | '30d'

export const PERIOD_OPTIONS: Array<{ id: StatsPeriod; label: string }> = [
  { id: '1h', label: '1 hora' },
  { id: '24h', label: '24 horas' },
  { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' },
]

export interface RouterOutage {
  started_at: string
  ended_at: string | null
  duration_seconds: number
  ongoing: boolean
  /** true si la caída ya estaba abierta al inicio del periodo: `started_at` es el inicio del periodo, no el real. */
  started_before_period: boolean
}

export interface RouterStats {
  period: StatsPeriod
  start?: string
  end?: string
  /** Bajada y subida del router por hora o por día (suma de clientes). */
  consumption: {
    unit: '5min' | 'hour' | 'day'
    buckets: Array<{ timestamp: string; interfaces: Record<string, { download_bytes: number; upload_bytes: number }> }>
  }
  availability: {
    availability_pct: number | null
    outages: number
    down_seconds: number
    observed_seconds: number
    recent_outages: RouterOutage[]
  }
  top: {
    ready: boolean
    total_bytes: number
    clients: Array<{ client_id: string | null; ip_address?: string | null; name: string; plan_name: string | null; total_bytes: number; share_pct: number }>
  }
}

export interface CommercialStats {
  period: StatsPeriod
  plan_mix: {
    plans: Array<{ plan_name: string; clients: number; price: number; monthly_revenue: number }>
    access: { static: number; pppoe: number }
    active_clients: number
    suspended_clients: number
    monthly_revenue: number
  }
  pressure: {
    ready: boolean
    total?: number
    clients: Array<{
      client_id: string
      name: string
      plan_name: string
      plan_down_mbps: number
      peak_down_mbps: number
      saturated_hours: number
      active_hours: number
      upgrade_plan: { name: string; price: number; extra: number } | null
    }>
  }
  peak_hours: {
    ready: boolean
    /** Consumo en bytes por día (lunes = 0) y hora local. */
    cells?: number[][]
    peak?: { weekday: number; hour: number; bytes: number } | null
    timezone?: string
  }
  inactive: {
    reliable: boolean
    total: number
    monthly_revenue: number
    clients: Array<{ client_id: string; name: string; plan_name: string | null; price: number; total_bytes: number }>
  }
}

export interface ResourcePoint {
  at: string
  cpu_avg: number | null
  cpu_max: number | null
  memory_pct: number | null
  temperature: number | null
  pppoe_sessions: number | null
  dhcp_leases: number | null
}

export interface RouterResources {
  period: StatsPeriod
  bin_seconds: number
  current: {
    at: string
    cpu_load: number | null
    memory_pct: number | null
    memory_total: number | null
    disk_pct: number | null
    disk_total: number | null
    temperature: number | null
    pppoe_sessions: number | null
    dhcp_leases: number | null
  } | null
  summary: {
    cpu_avg: number | null
    cpu_peak: number | null
    memory_peak: number | null
    temperature_peak: number | null
    pppoe_peak: number | null
    dhcp_peak: number | null
  }
  series: ResourcePoint[]
}
