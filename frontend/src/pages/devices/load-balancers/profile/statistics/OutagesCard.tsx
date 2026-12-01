import { formatDuration, type InterfaceStats, type Outage } from './statsData'

interface OutagesCardProps {
  outages: Outage[]
  items: InterfaceStats[]
  periodLabel: string
  formatMoment: (iso: string | null) => string
}

/** Detalle de las caídas de enlace del periodo (la más reciente primero). */
export function OutagesCard({ outages, items, periodLabel, formatMoment }: OutagesCardProps) {
  const nameOf = (name: string) => {
    const label = items.find((i) => i.name === name)?.label
    return label ? `${label} (${name})` : name
  }

  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Caídas de enlace</h3>
        <p className="text-[11px] text-muted-foreground first-letter:uppercase">
          {periodLabel} · hasta las 50 más recientes; el registro se conserva 90 días.
        </p>
      </div>
      {outages.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">No se registraron caídas.</p>
      ) : (
        <div className="max-h-72 overflow-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Interfaz</th>
                <th>Inicio</th>
                <th>Recuperación</th>
                <th>Duración</th>
              </tr>
            </thead>
            <tbody className="text-xs">
              {outages.map((outage) => (
                <tr key={`${outage.interface}-${outage.started_at}-${outage.ended_at}`}>
                  <td className="text-foreground">{nameOf(outage.interface)}</td>
                  <td className="font-mono">{formatMoment(outage.started_at)}</td>
                  <td className="font-mono">
                    {outage.ended_at ? formatMoment(outage.ended_at) : <span className="text-amber-400 font-sans">Sin registrar</span>}
                  </td>
                  <td className="font-mono">{outage.duration_seconds === null ? '—' : formatDuration(outage.duration_seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
