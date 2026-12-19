import type { ReactNode } from 'react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import { formatUptime } from '@/lib/utils'
import type { RouterStats } from './statsTypes'

function Card({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="glass-card p-4 space-y-1">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="text-lg font-semibold text-foreground font-mono leading-tight">{children}</div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

const rates = (down: number | null, up: number | null) =>
  down === null || up === null ? '—' : <>↓ {formatSpeed(down)}<br />↑ {formatSpeed(up)}</>

interface TrafficSummaryProps {
  /** Tráfico en vivo sumado de los clientes (bps), o null si no hay datos. */
  liveDownload: number | null
  liveUpload: number | null
  peakDownload: number | null
  peakUpload: number | null
  volumeBytes: number | null
  periodLabel: string
}

/** Cifras de tráfico: ahora, pico del periodo y consumo del periodo. */
export function TrafficSummaryCards(props: TrafficSummaryProps) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <Card label="Tráfico ahora" hint="Suma de los clientes">{rates(props.liveDownload, props.liveUpload)}</Card>
      <Card label={`Pico · ${props.periodLabel}`}>{rates(props.peakDownload, props.peakUpload)}</Card>
      <Card label={`Consumo · ${props.periodLabel}`} hint="Descarga + subida">
        {props.volumeBytes === null ? '—' : formatBytes(props.volumeBytes)}
      </Card>
    </div>
  )
}

interface HealthSummaryProps {
  total: number
  active: number
  percentage: number
  uptime: string | null | undefined
  availability: RouterStats['availability'] | undefined
  periodLabel: string
}

/** Salud del router y de la base de clientes: clientes, tiempo activo y disponibilidad. */
export function HealthSummaryCards(props: HealthSummaryProps) {
  const { availability: av } = props
  const pct = av?.availability_pct ?? null
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
      <Card label="Clientes" hint={`${props.active} activos · ${props.total - props.active} suspendidos · ${props.percentage.toFixed(1)}% activos`}>{props.total}</Card>
      <Card label="Tiempo activo" hint="Desde el último reinicio">{props.uptime ? formatUptime(props.uptime) : '—'}</Card>
      <Card
        label={`Disponibilidad · ${props.periodLabel}`}
        hint={av ? (av.outages ? `${av.outages} caída${av.outages === 1 ? '' : 's'} · ${formatDuration(av.down_seconds)}` : 'Sin caídas') : undefined}
      >
        <span className={pct === null ? '' : pct >= 99.5 ? 'text-emerald-400' : pct >= 95 ? 'text-amber-400' : 'text-red-400'}>
          {pct === null ? '—' : `${pct}%`}
        </span>
      </Card>
    </div>
  )
}
