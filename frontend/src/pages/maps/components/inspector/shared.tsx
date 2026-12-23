/**
 * Piezas compartidas del panel de inspección: métricas, chips de nodo y encabezado.
 */
import { Crosshair, Router as RouterIcon, X } from 'lucide-react'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { toBadgeStatus } from './status'

export function MetricBox({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-lg border border-border/50 bg-secondary/35 px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xs font-semibold font-mono truncate" style={accent ? { color: accent } : undefined}>
        {value}
      </div>
    </div>
  )
}

export function NodeChip({
  label,
  sub,
  onClick,
}: {
  label: string
  sub?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/50 bg-secondary/30 px-2.5 py-1.5 text-left text-xs hover:border-primary/50 hover:bg-secondary/60 transition-colors"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground">{label}</span>
        {sub && <span className="block truncate text-[10px] font-mono text-muted-foreground">{sub}</span>}
      </span>
      <Crosshair className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
}

export function PanelHeader({
  icon: Icon,
  iconBg,
  kicker,
  title,
  status,
  onClose,
  onFocus,
}: {
  icon: typeof RouterIcon
  iconBg: string
  kicker: string
  title: string
  status?: string | null
  onClose: () => void
  onFocus?: () => void
}) {
  return (
    <div className="flex items-start gap-3 border-b border-border/60 p-4">
      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
        <Icon className="h-4.5 w-4.5 text-white" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{kicker}</div>
        <h3 className="truncate text-sm font-bold text-foreground">{title}</h3>
        {status && (
          <div className="mt-1">
            <RouterStatusBadge status={toBadgeStatus(status)} size="sm" />
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {onFocus && (
          <button
            type="button"
            onClick={onFocus}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            title="Centrar vista en este elemento"
          >
            <Crosshair className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

