/**
 * AlertsPanel — Panel flotante izquierdo colapsable con las alertas activas de red
 * en la misma posición y estilo que Capas y Visualización (FiltersPanel).
 */
import { AlertTriangle, X } from 'lucide-react'
import type { NodeType, SnapshotAlert } from '../types'

interface Props {
  open: boolean
  onClose: () => void
  alerts: SnapshotAlert[]
  onFocusNode: (nodeType: NodeType, id: string) => void
}

export function AlertsPanel({ open, onClose, alerts, onFocusNode }: Props) {
  if (!open) return null

  const handleAlertClick = (alert: SnapshotAlert) => {
    const idx = alert.node_key.indexOf(':')
    if (idx === -1) return
    const type = alert.node_key.slice(0, idx) as NodeType
    const id = alert.node_key.slice(idx + 1)
    onClose()
    onFocusNode(type, id)
  }

  return (
    <aside className="absolute inset-x-2 bottom-2 top-auto z-[550] max-h-[68dvh] overflow-y-auto rounded-2xl border border-border/70 bg-card/95 p-3.5 sm:p-4 shadow-2xl backdrop-blur-md space-y-3 animate-fade-in md:inset-x-auto md:left-auto md:right-3 md:top-[68px] md:bottom-3 md:max-h-none md:w-72 md:rounded-xl">
      <div className="mx-auto -mt-1 mb-1 h-1 w-10 rounded-full bg-border/80 md:hidden" />
      <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-foreground">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          Alertas de red ({alerts.length})
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
          title="Cerrar alertas"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {alerts.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          Sin alertas activas en esta vista.
        </p>
      ) : (
        <div className="space-y-1">
          {alerts.map((a) => (
            <button
              key={a.code}
              type="button"
              onClick={() => handleAlertClick(a)}
              className="flex w-full items-start gap-2 rounded-lg border border-transparent bg-secondary/30 px-2.5 py-2 text-left text-xs hover:border-border/70 hover:bg-secondary/70 transition-colors"
            >
              <span
                className={`mt-1 h-2 w-2 shrink-0 rounded-full ${a.severity === 'critical' ? 'bg-red-500' : 'bg-amber-400'
                  }`}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-foreground truncate">{a.node_name}</span>
                <span className="block text-[11px] text-muted-foreground">{a.message}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}
