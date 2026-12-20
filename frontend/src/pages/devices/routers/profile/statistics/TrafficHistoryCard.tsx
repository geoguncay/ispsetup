import { Activity } from 'lucide-react'
import TrafficChart, { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import type { StatsPeriod } from './statsTypes'

const BUCKET_SECONDS: Record<StatsPeriod, number> = {
  '1h': 60,
  '24h': 300,
  '7d': 3600,
  '30d': 14400,
}

const PERIOD_MS: Record<StatsPeriod, number> = {
  '1h': 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000,
}

/**
 * Expande la serie a todos los intervalos del periodo [start, end), dejando `null` donde no hay
 * muestras para mostrar el espacio sin datos y los huecos reales (igual que en Balanceadores).
 */
function buildFullPeriodSeries(
  series: TrafficDataPoint[],
  period: StatsPeriod,
  periodStart?: string,
  periodEnd?: string,
): TrafficDataPoint[] {
  if (series.length === 0) return []

  const step = BUCKET_SECONDS[period] * 1000
  const bySlot = new Map<number, { rx: number | null; tx: number | null }>()
  let maxPointMs = 0
  for (const point of series) {
    const ms = new Date(point.timestamp).getTime()
    if (!Number.isFinite(ms)) continue
    if (ms > maxPointMs) maxPointMs = ms
    const slot = Math.floor(ms / step) * step
    bySlot.set(slot, { rx: point.rx_rate, tx: point.tx_rate })
  }
  if (bySlot.size === 0) return []

  const parsedEnd = periodEnd ? new Date(periodEnd).getTime() : NaN
  const endMs = Math.max(Number.isFinite(parsedEnd) ? parsedEnd : Date.now(), maxPointMs + 1)
  const parsedStart = periodStart ? new Date(periodStart).getTime() : NaN
  const startMs = Number.isFinite(parsedStart) ? parsedStart : endMs - PERIOD_MS[period]

  const out: TrafficDataPoint[] = []
  for (let at = Math.floor(startMs / step) * step; at < endMs; at += step) {
    const slot = bySlot.get(at)
    out.push({
      timestamp: at,
      rx_rate: slot?.rx ?? null,
      tx_rate: slot?.tx ?? null,
    })
  }
  return out
}

interface TrafficHistoryCardProps {
  series: TrafficDataPoint[]
  period: StatsPeriod
  periodStart?: string
  periodEnd?: string
  liveDownload?: number | null
  liveUpload?: number | null
  isLoading: boolean
}

/** Tasa de descarga y subida del router a lo largo del periodo elegido. */
export function TrafficHistoryCard({
  series, period, periodStart, periodEnd, liveDownload, liveUpload, isLoading,
}: TrafficHistoryCardProps) {
  const fullSeries = buildFullPeriodSeries(series, period, periodStart, periodEnd)

  return (
    <section className="glass-card p-5 space-y-3 h-full flex flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Activity className="h-4 w-4 text-brand-400" /> Tráfico en el tiempo
          </h3>
          <p className="text-[11px] text-muted-foreground">Descarga y subida promedio de todos los clientes del router.</p>
        </div>
        {(liveDownload != null || liveUpload != null) && (
          <div className="flex flex-wrap items-center gap-4 font-mono text-xs">
            <span>
              <span className="inline-block w-2 h-2 rounded-full bg-cyan-400 mr-1.5" />
              <span className="text-muted-foreground mr-1">RX</span>
              <strong className="text-cyan-400 font-semibold">{formatSpeed(liveDownload ?? 0)}</strong>
            </span>
            <span>
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 mr-1.5" />
              <span className="text-muted-foreground mr-1">TX</span>
              <strong className="text-emerald-400 font-semibold">{formatSpeed(liveUpload ?? 0)}</strong>
            </span>
          </div>
        )}
      </div>
      {isLoading ? (
        <p className="py-16 text-center text-xs text-muted-foreground">Cargando historial…</p>
      ) : fullSeries.length === 0 ? (
        <p className="py-16 text-center text-xs text-muted-foreground">
          Sin historial de tráfico en este periodo. Se llena cuando el router envía tráfico por cliente.
        </p>
      ) : (
        <div className="h-72"><TrafficChart data={fullSeries} range={period} height="100%" animate={false} /></div>
      )}
    </section>
  )
}
