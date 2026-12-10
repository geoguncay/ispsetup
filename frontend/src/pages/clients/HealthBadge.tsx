import { Bell } from 'lucide-react'
import { HEALTH_LEVELS, type ClientHealthSummary } from './healthLevel'

/** Puntaje de salud en la lista de clientes: icono y etiqueta del nivel (nunca solo color) y alertas. */
export function HealthBadge({ health }: { health: ClientHealthSummary | null | undefined }) {
  if (!health) return <span className="text-xs italic text-muted-foreground">—</span>
  const level = HEALTH_LEVELS[health.level] ?? HEALTH_LEVELS.unknown
  const known = health.level !== 'unknown'
  const title = `${level.label}${known ? ` · ${Math.round(health.score)}/100` : ''}`
    + (health.alert_count ? ` · ${health.alert_count} alerta${health.alert_count === 1 ? '' : 's'}` : '')
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" title={title} aria-label={title}>
      <level.Icon className="h-3.5 w-3.5 shrink-0" style={{ color: level.color }} aria-hidden />
      <span className={known ? 'font-mono font-semibold text-foreground' : 'text-muted-foreground'}>
        {known ? Math.round(health.score) : 'Sin datos'}
      </span>
      {health.alert_count > 0 && (
        <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
          <Bell className="h-3 w-3" aria-hidden />{health.alert_count}
        </span>
      )}
    </span>
  )
}
