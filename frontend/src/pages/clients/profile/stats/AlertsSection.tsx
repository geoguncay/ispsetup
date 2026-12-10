import { AlertTriangle, XCircle } from 'lucide-react'
import type { HealthAlert } from './types'
import { STATUS } from './chartTheme'

const SEVERITY = {
  critical: { label: 'Crítica', color: STATUS.critical, Icon: XCircle },
  warning: { label: 'Aviso', color: STATUS.warning, Icon: AlertTriangle },
} as const

/**
 * Alertas activas del cliente. Usan ventanas fijas (30 días de disponibilidad y calidad, 7 días de
 * saturación, 24 h frente a la semana anterior para la señal), no el periodo elegido.
 */
export function AlertsSection({ alerts }: { alerts: HealthAlert[] }) {
  if (!alerts.length) return null
  return (
    <section className="glass-card p-4" aria-label="Alertas del cliente">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          {alerts.length} alerta{alerts.length === 1 ? '' : 's'} activa{alerts.length === 1 ? '' : 's'}
        </h3>
        <p className="text-[11px] text-muted-foreground">Umbrales en Ajustes → Integraciones → Salud de clientes</p>
      </div>
      <ul className="mt-2 space-y-1.5">
        {alerts.map((a, i) => {
          const sev = SEVERITY[a.severity]
          return (
            <li key={`${a.code}-${i}`} className="flex items-start gap-2 text-xs">
              <sev.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: sev.color }} aria-hidden />
              <span className="shrink-0 font-semibold text-foreground">{sev.label}:</span>
              <span className="text-muted-foreground">{a.message}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
