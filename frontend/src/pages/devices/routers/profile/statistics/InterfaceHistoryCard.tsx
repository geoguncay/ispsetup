import { useMemo, useState } from 'react'
import { Network } from 'lucide-react'
import TrafficChart, { type TrafficDataPoint } from '@/components/charts/TrafficChart'
import type { InterfaceTrafficPoint } from '@/types/api'
import type { StatsPeriod } from './statsTypes'

interface InterfaceHistoryCardProps {
  points: InterfaceTrafficPoint[]
  period: StatsPeriod
  isLoading: boolean
}

/**
 * Historial de tráfico por interfaz del router. Muestra la interfaz elegida (por defecto la de
 * mayor tráfico promedio del periodo) reutilizando la gráfica de tráfico.
 */
export function InterfaceHistoryCard({ points, period, isLoading }: InterfaceHistoryCardProps) {
  const [selected, setSelected] = useState<string | null>(null)

  const interfaces = useMemo(() => {
    const totals = new Map<string, number>()
    for (const point of points) {
      totals.set(point.interface_name, (totals.get(point.interface_name) ?? 0) + point.rx_rate + point.tx_rate)
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  }, [points])

  // Si la interfaz elegida ya no existe en el periodo, se usa la primera disponible.
  const active = selected && interfaces.includes(selected) ? selected : interfaces[0] ?? null

  const chartData = useMemo<TrafficDataPoint[]>(
    () =>
      points
        .filter((point) => point.interface_name === active)
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
        .map((point) => ({ timestamp: point.timestamp, rx_rate: point.rx_rate, tx_rate: point.tx_rate })),
    [points, active],
  )

  return (
    <section className="glass-card p-5 space-y-3 flex flex-col">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Network className="h-4 w-4 text-brand-400" /> Historial por interfaz
          </h3>
        </div>
        {interfaces.length > 0 && (
          <select
            value={active ?? ''}
            onChange={(e) => setSelected(e.target.value)}
            className="input-field cursor-pointer text-sm"
            aria-label="Interfaz"
          >
            {interfaces.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        )}
      </div>
      {isLoading ? (
        <p className="py-16 text-center text-xs text-muted-foreground">Cargando historial…</p>
      ) : chartData.length === 0 ? (
        <p className="py-16 text-center text-xs text-muted-foreground">
          Sin historial de interfaces en este periodo. Se llena cuando el router envía muestras de tráfico.
        </p>
      ) : (
        <div className="h-72"><TrafficChart data={chartData} range={period} height="100%" animate={false} /></div>
      )}
    </section>
  )
}
