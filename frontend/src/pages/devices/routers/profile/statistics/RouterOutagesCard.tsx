import { PlugZap } from 'lucide-react'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import type { RouterStats } from './statsTypes'

/** Caídas recientes del router en el periodo, con su duración. */
export function RouterOutagesCard({ availability, periodLabel }: { availability: RouterStats['availability'] | undefined; periodLabel: string }) {
  const outages = availability?.recent_outages ?? []
  const moment = (iso: string) => new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <section className="glass-card p-5 space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <PlugZap className="h-4 w-4 text-brand-400" /> Caídas · {periodLabel}
      </h3>
      {availability?.availability_pct === null ? (
        <p className="py-6 text-center text-xs text-muted-foreground">Aún no hay historial de conexión suficiente para medir la disponibilidad.</p>
      ) : outages.length === 0 ? (
        <p className="py-6 text-center text-xs text-emerald-400">Sin caídas en este periodo.</p>
      ) : (
        <table className="data-table">
          <thead><tr><th>Inicio</th><th>Fin</th><th>Duración</th></tr></thead>
          <tbody className="font-mono text-xs">
            {outages.map((outage) => (
              <tr key={outage.started_at}>
                <td>{outage.started_before_period ? <span className="text-muted-foreground">Antes del periodo</span> : moment(outage.started_at)}</td>
                <td>{outage.ongoing ? <span className="text-red-400">En curso</span> : moment(outage.ended_at as string)}</td>
                <td className="text-foreground">{formatDuration(outage.duration_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
