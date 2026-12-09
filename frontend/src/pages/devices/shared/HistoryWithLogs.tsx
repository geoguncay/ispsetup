import { useState, type ReactNode } from 'react'
import { LogsTab } from './LogsTab'

interface HistoryWithLogsProps {
  /** Ruta del equipo en la API: `/routers/{id}` o `/load-balancers/{id}`. */
  devicePath: string
  /** El log de RouterOS solo existe con el Debug del equipo activo. */
  showLogs: boolean
  pollingPaused: boolean
  /** Historial de la plataforma (eventos de auditoría, conexión, puertos, scripts). */
  children: ReactNode
}

type Source = 'plataforma' | 'routeros'

const SOURCES: Array<{ id: Source; label: string }> = [
  { id: 'plataforma', label: 'Eventos de la plataforma' },
  { id: 'routeros', label: 'Log del sistema RouterOS' },
]

/** Historial único: eventos de la plataforma y, con Debug activo, el log del sistema RouterOS. */
export function HistoryWithLogs({ devicePath, showLogs, pollingPaused, children }: HistoryWithLogsProps) {
  const [source, setSource] = useState<Source>('plataforma')
  if (!showLogs) return <>{children}</>

  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Origen del historial">
        {SOURCES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={source === item.id}
            onClick={() => setSource(item.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${source === item.id
              ? 'bg-brand-500/20 text-brand-400'
              : 'text-muted-foreground hover:text-foreground'}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {source === 'plataforma' ? children : <LogsTab devicePath={devicePath} pollingPaused={pollingPaused} />}
    </div>
  )
}
