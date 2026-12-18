import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import { listAlertEvents, type AlertEvent, type AlertSeverity } from '@/services/alerts'

/**
 * Categoría de una fila del historial. Describe qué pasó, no de qué tabla vino el dato:
 * un "Conectado" es siempre `conexion`, sea router, balanceador o AP.
 */
export type HistoryKind = 'conexion' | 'configuracion' | 'cliente' | 'alerta' | 'puerto' | 'script' | 'log'

export const KIND_LABELS: Record<HistoryKind, string> = {
  conexion: 'Conexión',
  configuracion: 'Configuración',
  cliente: 'Cliente',
  alerta: 'Alerta',
  puerto: 'Puerto',
  script: 'Script',
  log: 'Log',
}

export const KIND_CLASSES: Record<HistoryKind, string> = {
  conexion: 'bg-sky-500/10 text-sky-400 border border-sky-500/20',
  configuracion: 'bg-secondary text-muted-foreground border border-border',
  cliente: 'bg-brand-500/10 text-brand-400 border border-brand-500/20',
  alerta: 'bg-amber-500/10 text-amber-400 border border-amber-500/20',
  puerto: 'bg-slate-500/10 text-slate-300 border border-slate-500/20',
  script: 'bg-brand-500/10 text-brand-400 border border-brand-500/20',
  log: 'bg-violet-500/10 text-violet-400 border border-violet-500/20',
}

export const OK_CLASS = 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
export const FAIL_CLASS = 'bg-destructive/10 text-destructive border border-destructive/20'
export const WARN_CLASS = 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
export const NEUTRAL_CLASS = 'bg-secondary text-muted-foreground border border-border'

export interface HistoryRow {
  key: string
  kind: HistoryKind
  /** Fecha ISO. Vacía si no se pudo determinar (en ese caso se muestra `dateLabel`). */
  at: string
  dateLabel?: string
  subject?: string | null
  event: { label: string; className: string }
  details: string[]
  by: string
  onClick?: () => void
  /** Sentido de conectividad, si la fila describe una caída (`down`) o una recuperación (`up`). */
  connectivity?: 'up' | 'down'
}

/** Fecha ISO para ordenar; las filas sin fecha van al final. */
export function rowTime(row: HistoryRow): number {
  const t = Date.parse(row.at)
  return Number.isNaN(t) ? 0 : t
}

// ── Conexión ─────────────────────────────────────────────────────────────

/** Acciones de auditoría de conexión de cada tipo de equipo. Todas se muestran igual. */
const CONNECTION_ACTIONS: Record<string, 'up' | 'down'> = {
  GATEWAY_ONLINE: 'up',
  GATEWAY_OFFLINE: 'down',
  LOAD_BALANCER_ONLINE: 'up',
  LOAD_BALANCER_OFFLINE: 'down',
  AP_ONLINE: 'up',
  AP_OFFLINE: 'down',
}

/** Si la acción de auditoría es una conexión, devuelve su etiqueta común ("Conectado" / "Desconectado"). */
export function connectionEvent(action: string): { event: { label: string; className: string }; connectivity: 'up' | 'down' } | null {
  const connectivity = CONNECTION_ACTIONS[action]
  if (!connectivity) return null
  return connectivity === 'up'
    ? { connectivity, event: { label: 'Conectado', className: OK_CLASS } }
    : { connectivity, event: { label: 'Desconectado', className: FAIL_CLASS } }
}

/**
 * Registros de auditoría que solo describen el envío de una alerta (ya aparece la alerta misma).
 * Se ocultan en el historial de equipos para no repetir el mismo aviso.
 */
export const HIDDEN_AUDIT_ACTIONS = new Set(['ALERT_SENT'])

/** Alertas de caída: describen el mismo hecho que una fila de conexión y no deben repetirse. */
const CONNECTIVITY_ALERT_TYPES = new Set(['router_down', 'lb_down', 'ap_down'])

/**
 * Quita las filas de conexión que repiten una alerta de caída (o recuperación) del mismo equipo.
 * La alerta se conserva porque tiene severidad, duración y revisión. Se consideran el mismo hecho
 * si ocurren dentro de `PAIR_WINDOW_MS`: la alerta de AP se abre tras su tiempo de espera, de ahí la ventana.
 */
const PAIR_WINDOW_MS = 30 * 60_000

export function dropRedundantConnectionRows(rows: HistoryRow[]): HistoryRow[] {
  const alerts = rows.filter((row) => row.kind === 'alerta' && row.connectivity)
  return rows.filter((row) => {
    if (row.kind !== 'conexion' || !row.connectivity) return true
    const t = rowTime(row)
    return !alerts.some((alert) => alert.connectivity === row.connectivity && Math.abs(rowTime(alert) - t) <= PAIR_WINDOW_MS)
  })
}

// ── Alertas ──────────────────────────────────────────────────────────────

const SEVERITY_EVENT: Record<AlertSeverity, { label: string; className: string }> = {
  critical: { label: 'Alerta crítica', className: FAIL_CLASS },
  warning: { label: 'Alerta', className: WARN_CLASS },
  info: { label: 'Información', className: KIND_CLASSES.conexion },
}

/** Quita etiquetas HTML de mensajes guardados antes de que el backend los guardara como texto plano. */
export function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function alertRows(alert: AlertEvent): HistoryRow[] {
  const details = [alert.title, ...(alert.message ? stripHtml(alert.message).split('\n').filter((line) => line.trim()) : [])]
  const connectivity = CONNECTIVITY_ALERT_TYPES.has(alert.alert_type)
  const rows: HistoryRow[] = [{
    key: `a-${alert.id}`,
    kind: 'alerta',
    at: alert.started_at,
    event: SEVERITY_EVENT[alert.severity] ?? SEVERITY_EVENT.info,
    details,
    by: alert.reviewed_by ?? alert.acknowledged_by ?? 'Sistema',
    connectivity: connectivity ? 'down' : undefined,
  }]
  if (alert.resolved_at) {
    rows.push({
      key: `a-${alert.id}-resuelta`,
      kind: 'alerta',
      at: alert.resolved_at,
      event: { label: 'Alerta resuelta', className: OK_CLASS },
      details: [alert.title],
      by: 'Sistema',
      connectivity: connectivity ? 'up' : undefined,
    })
  }
  return rows
}

/** Alertas del equipo (activas y resueltas) convertidas en filas del historial. */
/**
 * Alertas que el historial no muestra porque ya aparecen como filas de Conexión:
 * - "Degradado (WAN caída)" se reemplaza por una fila por cada WAN que cae o vuelve (balanceadores).
 * - "Fuera de línea" de un router se reemplaza por sus filas Conectado / Desconectado de la auditoría.
 */
const HIDDEN_ALERT_TYPES = new Set(['wan_degraded'])
const HIDDEN_ALERT_TYPES_BY_ENTITY: Record<string, Set<string>> = {
  Router: new Set(['router_down']),
}

function isHiddenAlert(alert: AlertEvent, entityType: string): boolean {
  return HIDDEN_ALERT_TYPES.has(alert.alert_type) || (HIDDEN_ALERT_TYPES_BY_ENTITY[entityType]?.has(alert.alert_type) ?? false)
}

export function useAlertHistoryRows(entityType: string, entityId: string | undefined, enabled: boolean, pollingPaused: boolean): HistoryRow[] {
  const { data } = useQuery({
    queryKey: ['device-alert-history', entityType, entityId],
    queryFn: () => listAlertEvents({ state: 'all', entity_type: entityType, entity_id: entityId, page: 1, page_size: 200 }),
    enabled: enabled && Boolean(entityId),
    refetchInterval: pollingPaused ? false : 15_000,
  })
  return useMemo(
    () => (data?.items ?? []).filter((alert) => !isHiddenAlert(alert, entityType)).flatMap(alertRows),
    [data, entityType],
  )
}

// ── Logs RouterOS ────────────────────────────────────────────────────────

export interface RouterOsLogEntry {
  time?: string
  topics?: string
  message?: string
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * RouterOS entrega la hora como `dec/17 12:30:00` o solo `12:30:00` (día de hoy).
 * Se asume el año actual; si no se reconoce el formato, se devuelve vacío.
 */
function parseRouterOsTime(raw: string | undefined): string {
  if (!raw) return ''
  const value = raw.trim().toLowerCase()
  const now = new Date()
  const full = value.match(/^([a-z]{3})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})$/)
  if (full) {
    const month = MONTHS.indexOf(full[1])
    if (month >= 0) {
      return new Date(now.getFullYear(), month, Number(full[2]), Number(full[3]), Number(full[4]), Number(full[5])).toISOString()
    }
  }
  const hms = value.match(/^(\d{1,2}):(\d{2}):(\d{2})$/)
  if (hms) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(hms[1]), Number(hms[2]), Number(hms[3])).toISOString()
  }
  return ''
}

function logRow(entry: RouterOsLogEntry, index: number): HistoryRow {
  const topics = entry.topics ?? ''
  const className = topics.includes('error') ? FAIL_CLASS : topics.includes('warning') ? WARN_CLASS : NEUTRAL_CLASS
  return {
    key: `l-${index}`,
    kind: 'log',
    at: parseRouterOsTime(entry.time),
    dateLabel: entry.time ?? '—',
    event: { label: topics || 'log', className },
    details: entry.message ? [entry.message] : [],
    by: 'RouterOS',
  }
}

/** Log del sistema RouterOS (solo disponible con el Debug del equipo activo). */
export function useDeviceLogRows(devicePath: string, enabled: boolean, pollingPaused: boolean): HistoryRow[] {
  const { data } = useQuery<{ logs: RouterOsLogEntry[]; total: number }>({
    queryKey: ['device-logs', devicePath],
    queryFn: async () => (await api.get(`${devicePath}/logs?limit=150`)).data,
    enabled,
    refetchInterval: pollingPaused ? false : 10_000,
  })
  return useMemo(() => (data?.logs ?? []).map(logRow), [data])
}
