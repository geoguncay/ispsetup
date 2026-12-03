import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Cable } from 'lucide-react'
import api from '@/services/api'
import { formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import type { PortEvent, PortEventType, ScriptRun } from '../types'

interface HistoryTabProps {
  loadBalancerId: string | undefined
  pollingPaused: boolean
  onSelectRun: (run: ScriptRun) => void
}

type HistoryView = 'puertos' | 'scripts'

const EVENT_LABELS: Record<PortEventType, { label: string; className: string; durationPrefix: string }> = {
  link_down: { label: 'Enlace caído', className: 'bg-destructive/10 text-destructive border border-destructive/20', durationPrefix: '' },
  link_up: { label: 'Enlace restablecido', className: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20', durationPrefix: 'Estuvo caído' },
  disabled: { label: 'Puerto deshabilitado', className: 'bg-slate-500/10 text-slate-400 border border-slate-500/20', durationPrefix: '' },
  enabled: { label: 'Puerto habilitado', className: 'bg-sky-500/10 text-sky-400 border border-sky-500/20', durationPrefix: 'Estuvo deshabilitado' },
  ip_changed: { label: 'Cambio de IP', className: 'bg-amber-500/10 text-amber-400 border border-amber-500/20', durationPrefix: '' },
  gateway_changed: { label: 'Cambio de gateway', className: 'bg-amber-500/10 text-amber-400 border border-amber-500/20', durationPrefix: '' },
  link_added: { label: 'Enlace agregado', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  link_removed: { label: 'Enlace eliminado', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  link_updated: { label: 'Enlace modificado', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  algorithm_changed: { label: 'Algoritmo cambiado', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  lan_added: { label: 'LAN agregada', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  lan_removed: { label: 'LAN eliminada', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
  lan_updated: { label: 'LAN modificada', className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20', durationPrefix: '' },
}

function formatDuration(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const parts: string[] = []
  if (days) parts.push(`${days} d`)
  if (hours) parts.push(`${hours} h`)
  if (minutes) parts.push(`${minutes} min`)
  if (seconds || parts.length === 0) parts.push(`${seconds} s`)
  return parts.join(' ')
}

/** Historial del balanceador: eventos de puertos (enlace caído/restablecido) y ejecuciones de scripts. */
export function HistoryTab({ loadBalancerId: id, pollingPaused, onSelectRun }: HistoryTabProps) {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [view, setView] = useState<HistoryView>('puertos')

  const { data: scriptRuns = [] } = useQuery<ScriptRun[]>({
    queryKey: ['load-balancer-script-runs', id],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}/script-runs`)
      return data
    },
    refetchInterval: pollingPaused ? false : 15_000,
  })

  const { data: portEvents = [] } = useQuery<PortEvent[]>({
    queryKey: ['load-balancer-port-events', id],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}/port-events`)
      return data
    },
    refetchInterval: pollingPaused ? false : 10_000,
  })

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {([['puertos', 'Eventos de puertos'], ['scripts', 'Ejecuciones de script']] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setView(value)}
            className={view === value ? 'btn-primary text-xs py-1.5 px-3' : 'btn-secondary text-xs py-1.5 px-3'}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'puertos' ? (
        <div className="glass-card overflow-x-auto">
          {portEvents.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground">
              <Cable className="w-10 h-10 mx-auto mb-2 text-muted-foreground/60" />
              Aún no se han registrado caídas ni cambios de estado en los puertos.
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Puerto</th>
                  <th>Evento</th>
                  <th>Detalle</th>
                  <th>Por</th>
                </tr>
              </thead>
              <tbody>
                {portEvents.map((event) => {
                  const meta = EVENT_LABELS[event.event_type]
                  return (
                    <tr key={event.id}>
                      <td className="text-xs font-mono text-muted-foreground">{formatDateTime(event.created_at, dateFormat, timeFormat)}</td>
                      <td className="font-mono text-sm font-semibold text-foreground">{event.interface_name || '—'}</td>
                      <td>
                        <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${meta.className}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="flex flex-wrap w-36 sm:w-auto text-xs text-muted-foreground">
                        {event.detail
                          ?? (event.duration_seconds != null ? `${meta.durationPrefix} ${formatDuration(event.duration_seconds)}` : '—')}
                      </td>
                      <td className="text-xs text-muted-foreground">{event.actor_name ?? 'Automático'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="glass-card overflow-x-auto">
          {scriptRuns.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground">
              <ClipboardList className="w-10 h-10 mx-auto mb-2 text-muted-foreground/60" />
              No se ha ejecutado ningún script todavía.
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Origen</th>
                  <th>Resultado</th>
                  <th>Ejecutado por</th>
                </tr>
              </thead>
              <tbody>
                {scriptRuns.map((run) => (
                  <tr key={run.id} onClick={() => onSelectRun(run)} className="cursor-pointer hover:bg-secondary/40 transition-colors">
                    <td className="text-xs font-mono text-muted-foreground">{formatDateTime(run.created_at, dateFormat, timeFormat)}</td>
                    <td>
                      <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-400 border border-brand-500/20">
                        {run.origin === 'template' ? `Plantilla (${run.algorithm ?? '—'})` : 'Script libre'}
                      </span>
                    </td>
                    <td>
                      <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${run.success
                        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                        : 'bg-destructive/10 text-destructive border border-destructive/20'
                        }`}>
                        {run.success ? 'Éxito' : 'Error'}
                      </span>
                    </td>
                    <td className="text-xs text-foreground">{run.executed_by_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}
