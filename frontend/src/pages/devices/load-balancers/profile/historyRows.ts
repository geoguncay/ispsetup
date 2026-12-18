import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import type { HistoryRow as BaseHistoryRow } from '@/pages/devices/shared/deviceHistory'
import type { PortEvent, PortEventType, ScriptRun } from './types'

interface ConnectionEvent {
  id: string
  action: 'LOAD_BALANCER_ONLINE' | 'LOAD_BALANCER_OFFLINE' | 'LOAD_BALANCER_WAN_DOWN' | 'LOAD_BALANCER_WAN_UP'
  detail: Record<string, unknown>
  created_at: string
}

/** Separa la etiqueta de WAN "ether2 (Starlink)" en interfaz y nombre. */
function parseWan(label: string): { iface: string; name: string | null } {
  const match = label.match(/^(.*?)\s*\((.*)\)$/)
  if (!match) return { iface: label, name: null }
  return { iface: match[1].trim(), name: match[2].trim() || null }
}

function wanRow(event: ConnectionEvent): HistoryRow {
  const down = event.action === 'LOAD_BALANCER_WAN_DOWN'
  const wan = parseWan(String(event.detail.wan ?? ''))
  const stillDown = Array.isArray(event.detail.still_down) ? (event.detail.still_down as string[]) : []
  const others = stillDown.map((label) => parseWan(label).name ?? parseWan(label).iface)
  const details = [`Interfaz ${wan.iface}`]
  if (others.length > 0) details.push(`Otras WAN caídas: ${others.join(', ')}`)
  return {
    key: `w-${event.id}`, kind: 'conexion', at: event.created_at, subject: wan.name ?? wan.iface,
    event: down ? { label: 'Desconectado', className: FAIL_CLASS } : { label: 'Conectado', className: OK_CLASS },
    details, by: 'Sistema',
  }
}

const REASON_LABELS: Record<string, string> = {
  offline: 'RouterOS no responde',
  tunnel_down: 'Túnel ZeroTier caído',
}

function connectionDetail(event: ConnectionEvent): string[] {
  const d = event.detail
  const lines: string[] = []
  if (event.action === 'LOAD_BALANCER_OFFLINE') {
    lines.push(`Causa: ${REASON_LABELS[String(d.reason)] ?? String(d.reason ?? 'desconocida')}`)
    if (typeof d.error === 'string') lines.push(`Error: ${d.error.length > 140 ? `${d.error.slice(0, 140)}…` : d.error}`)
    if (d.zerotier_online === true) lines.push('El túnel ZeroTier sigue activo')
  } else {
    if (typeof d.downtime_seconds === 'number') {
      const previous = typeof d.previous_reason === 'string' ? ` (${REASON_LABELS[d.previous_reason] ?? d.previous_reason})` : ''
      lines.push(`Estuvo caído ${formatDuration(d.downtime_seconds)}${previous}`)
    }
    if (typeof d.ros_version === 'string') lines.push(`RouterOS ${d.ros_version}`)
  }
  return lines
}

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

export { KIND_CLASSES, KIND_LABELS, type HistoryKind } from '@/pages/devices/shared/deviceHistory'

const OK_CLASS = 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
const FAIL_CLASS = 'bg-destructive/10 text-destructive border border-destructive/20'

export interface HistoryRow extends BaseHistoryRow {
  run?: ScriptRun
}


/** Línea de tiempo única del balanceador: conexión del equipo, eventos de puertos y ejecuciones de scripts (más recientes primero). */
export function useHistoryRows(id: string | undefined, pollingPaused: boolean): HistoryRow[] {
  const { data: scriptRuns = [] } = useQuery<ScriptRun[]>({
    queryKey: ['load-balancer-script-runs', id],
    queryFn: async () => (await api.get(`/load-balancers/${id}/script-runs`)).data,
    refetchInterval: pollingPaused ? false : 15_000,
  })

  const { data: portEvents = [] } = useQuery<PortEvent[]>({
    queryKey: ['load-balancer-port-events', id],
    queryFn: async () => (await api.get(`/load-balancers/${id}/port-events`)).data,
    refetchInterval: pollingPaused ? false : 10_000,
  })

  const { data: connectionEvents = [] } = useQuery<ConnectionEvent[]>({
    queryKey: ['load-balancer-connection-events', id],
    queryFn: async () => (await api.get(`/load-balancers/${id}/connection-events`)).data,
    refetchInterval: pollingPaused ? false : 15_000,
  })

  return [
    ...connectionEvents.map((event): HistoryRow => {
      if (event.action === 'LOAD_BALANCER_WAN_DOWN' || event.action === 'LOAD_BALANCER_WAN_UP') return wanRow(event)
      const online = event.action === 'LOAD_BALANCER_ONLINE'
      return {
        key: `c-${event.id}`, kind: 'conexion', at: event.created_at, subject: null,
        event: { label: online ? 'Conectado' : 'Desconectado', className: online ? OK_CLASS : FAIL_CLASS },
        details: connectionDetail(event), by: 'Sistema', connectivity: online ? 'up' : 'down',
      }
    }),
    ...portEvents.map((event): HistoryRow => {
      const meta = EVENT_LABELS[event.event_type]
      const detail = event.detail
        ?? (event.duration_seconds != null ? `${meta.durationPrefix} ${formatDuration(event.duration_seconds)}`.trim() : null)
      return {
        key: `p-${event.id}`, kind: 'puerto', at: event.created_at, subject: event.interface_name || null,
        event: { label: meta.label, className: meta.className },
        details: detail ? [detail] : [], by: event.actor_name ?? 'Sistema',
      }
    }),
    ...scriptRuns.map((run): HistoryRow => ({
      key: `s-${run.id}`, kind: 'script', at: run.created_at, subject: null,
      event: { label: run.success ? 'Script ejecutado' : 'Script con error', className: run.success ? OK_CLASS : FAIL_CLASS },
      details: [run.origin === 'template' ? `Plantilla (${run.algorithm ?? '—'})` : 'Script libre'],
      by: run.executed_by_name ?? '—', run,
    })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
}
