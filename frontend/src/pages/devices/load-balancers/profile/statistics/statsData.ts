import type { TrafficDataPoint } from '@/components/charts/TrafficChart'
import type { LbInterface } from '../types'

export type StatsRange = '1h' | '24h' | '7d' | '30d' | 'month' | 'custom'
export type PeriodChoice = 'live' | StatsRange

export type InterfaceRole = 'wan' | 'lan' | 'bridge'

export interface InterfaceStats {
  name: string
  role: InterfaceRole
  /** false = su tráfico ya está contado en otra interfaz. */
  counted_in_total: boolean
  label: string | null
  download_bytes: number
  upload_bytes: number
  download_avg_bps: number | null
  upload_avg_bps: number | null
  download_peak_bps: number | null
  upload_peak_bps: number | null
  download_peak_at: string | null
  upload_peak_at: string | null
  availability_pct: number | null
  down_seconds: number
  coverage_pct: number
  outages: number
  series: Array<{ timestamp: string; download_bps: number; upload_bps: number }>
}

export interface WanShare {
  interface: string
  label: string | null
  weight: number | null
  priority: number | null
  configured_pct: number | null
  actual_pct: number | null
}

export interface ConsumptionStats {
  unit: 'hour' | 'day'
  /** Todas las horas o días del periodo; `interfaces` vacío = sin datos. */
  buckets: Array<{ timestamp: string; interfaces: Record<string, { download_bytes: number; upload_bytes: number }> }>
}

export interface Outage {
  interface: string
  started_at: string | null
  /** null = no se registró la recuperación */
  ended_at: string | null
  duration_seconds: number | null
}

export interface LoadBalancerStats {
  start: string
  end: string
  bucket_seconds: number
  source: 'raw' | 'hourly'
  interfaces: InterfaceStats[]
  wan_share: WanShare[]
  consumption: ConsumptionStats
  outages: Outage[]
}

/** 'all' | 'wan' | 'lan' | nombre de una interfaz */
export type InterfaceFilter = string

export const ROLE_LABEL: Record<InterfaceRole, string> = { wan: 'WAN', lan: 'LAN', bridge: 'Bridge' }

/** Interfaces que muestran las tarjetas con el filtro elegido. */
export function visibleInterfaces(all: InterfaceStats[], filter: InterfaceFilter): InterfaceStats[] {
  if (filter === 'all') return all
  if (filter === 'wan') return all.filter((i) => i.role === 'wan')
  if (filter === 'lan') return all.filter((i) => i.role !== 'wan')
  return all.filter((i) => i.name === filter)
}

/**
 * Interfaces que se suman en los totales y en la gráfica. Nunca se mezcla el mismo tráfico
 * dos veces: "Todas" suma las WAN, y en LAN solo la interfaz principal de cada red.
 */
export function summedInterfaces(all: InterfaceStats[], filter: InterfaceFilter): InterfaceStats[] {
  const wan = all.filter((i) => i.role === 'wan')
  const lan = all.filter((i) => i.role !== 'wan' && i.counted_in_total)
  if (filter === 'all') return wan.length ? wan : lan
  if (filter === 'wan') return wan
  if (filter === 'lan') return lan
  return all.filter((i) => i.name === filter)
}

/** Serie sumada, con `null` en los intervalos sin muestras para que se vea el hueco. */
export function periodSeries(stats: LoadBalancerStats, items: InterfaceStats[]): TrafficDataPoint[] {
  const step = stats.bucket_seconds * 1000
  const sums = new Map<number, { rx: number; tx: number }>()
  for (const item of items) {
    for (const point of item.series) {
      const at = new Date(point.timestamp).getTime()
      const slot = sums.get(at) ?? { rx: 0, tx: 0 }
      slot.rx += point.download_bps
      slot.tx += point.upload_bps
      sums.set(at, slot)
    }
  }
  if (sums.size === 0) return []

  const series: TrafficDataPoint[] = []
  const end = new Date(stats.end).getTime()
  for (let at = Math.floor(new Date(stats.start).getTime() / step) * step; at < end; at += step) {
    const slot = sums.get(at)
    series.push({ timestamp: at, rx_rate: slot?.rx ?? null, tx_rate: slot?.tx ?? null })
  }
  return series
}

/** Descarga y subida actuales de una interfaz: en LAN lo que el puerto envía es la descarga. */
export function liveRates(item: InterfaceStats, live: LbInterface | undefined) {
  if (!live) return null
  return item.role === 'wan'
    ? { download: live.rx_rate, upload: live.tx_rate }
    : { download: live.tx_rate, upload: live.rx_rate }
}

export function sumLiveRates(items: InterfaceStats[], interfaces: LbInterface[]) {
  let found = false
  const total = { download: 0, upload: 0 }
  for (const item of items) {
    const rates = liveRates(item, interfaces.find((i) => i.name === item.name))
    if (!rates) continue
    found = true
    total.download += rates.download
    total.upload += rates.upload
  }
  return found ? total : null
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ${minutes % 60} min`
  return `${Math.floor(hours / 24)} d ${hours % 24} h`
}
