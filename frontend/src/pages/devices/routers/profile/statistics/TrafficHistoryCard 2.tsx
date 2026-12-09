import { Activity } from 'lucide-react'
import TrafficChart, { type TrafficDataPoint } from '@/components/charts/TrafficChart'
import type { StatsPeriod } from './statsTypes'

interface TrafficHistoryCardProps {
  series: TrafficDataPoint[]
  period: StatsPeriod
  isLoading: boolean
}

/** Tasa de descarga y subida del router a lo largo del periodo elegido. */
export function TrafficHistoryCard({ series, period, isLoading }: TrafficHistoryCardProps) {
  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Activity className="h-4 w-4 text-brand-400" /> Tráfico en el tiempo
        </h3>
        <p className="text-[11px] text-muted-foreground">Descarga y subida promedio de todos los clientes del router.</p>
      </div>
      {isLoading ? (
        <p className="py-16 text-center text-xs text-muted-foreground">Cargando historial…</p>
      ) : series.length === 0 ? (
        <p className="py-16 text-center text-xs text-muted-foreground">
          Sin historial de tráfico en este periodo. Se llena cuando el router envía tráfico por cliente.
        </p>
      ) : (
        <div className="h-72"><TrafficChart data={series} range={period} height="100%" animate={false} /></div>
      )}
    </section>
  )
}
