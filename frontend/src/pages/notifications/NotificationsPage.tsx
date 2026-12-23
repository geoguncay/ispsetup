/**
 * NotificationsPage (ruta /notificaciones) — centro de notificaciones, al que se entra desde la campana.
 *
 * - Activas / Historial: eventos de `/alerts/events` (conectividad de routers y balanceadores,
 *   APs, salud de equipos, respaldos y reglas de tráfico). Cada fila se expande para ver la
 *   línea de tiempo de estados y el seguimiento técnico (tomar, notas, cerrar revisión).
 *   Las alertas se cierran solas al normalizarse; la revisión es aparte.
 * - Canales, reglas y preferencias se configuran en Ajustes ▸ Notificaciones.
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell, BellRing, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Hand, Loader2, MessageSquare, Search, Send,
  ShieldCheck, SlidersHorizontal,
} from 'lucide-react'
import {
  ALERT_TYPE_LABELS,
  REVIEW_LABELS,
  getAlertSummary,
  getAlertTimeline,
  listAlertEvents,
  markAlertFeedRead,
  type AlertEvent,
  type ReviewStatus,
} from '@/services/alerts'
import { cn, formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { useAuthStore } from '@/stores/authStore'
import { AlertEventDetailPanel } from '@/pages/alerts/AlertEventDetail'

const PAGE_SIZE = 10

const SEVERITY_DOT: Record<string, string> = {
  critical: 'bg-red-500',
  warning: 'bg-amber-500',
  info: 'bg-sky-500',
}

function entityLink(e: AlertEvent): string | null {
  if (e.entity_type === 'Router') return `/routers/${e.entity_id}`
  if (e.entity_type === 'LoadBalancer') return `/load-balancers/${e.entity_id}`
  if (e.entity_type === 'AccessPoint') return `/access-points/${e.entity_id}`
  if (e.entity_type === 'Client') return `/clients/${e.entity_id}`
  if (e.entity_type === 'System') return '/settings'
  return null
}

function formatDuration(fromIso: string, toIso: string | null): string {
  const ms = (toIso ? new Date(toIso).getTime() : Date.now()) - new Date(fromIso).getTime()
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m ${total % 60}s`
  return `${total}s`
}

function detailText(e: AlertEvent): string | null {
  const d = e.details ?? {}
  const failover = d.failover as { primary?: string; active_backup?: string } | undefined
  if (failover?.primary) {
    return `WAN principal caída: ${failover.primary}${failover.active_backup ? ` · en uso: ${failover.active_backup}` : ''}`
  }
  if (typeof d.suppressed_by === 'string') return `Sin notificar: depende de ${d.suppressed_by}, que también estaba caído`
  if (typeof d.detail === 'string') return d.detail
  if (Array.isArray(d.wans_down) && d.wans_down.length) return `WAN afectada: ${d.wans_down.join(', ')}`
  if (typeof d.error === 'string' && d.error) return d.error
  return null
}

/** Ruta completa de estados de la alerta (p. ej. "Fuera de línea → Sin salida a Internet → En línea"). */
function timelinePath(e: AlertEvent): string | null {
  const labels = (e.timeline ?? []).map((t) => t.label)
  if (labels.length === 0) return null
  return labels.join(' → ')
}

/** Estado actual de la alerta: el último estado del equipo (details.status), o "Recuperado" si ya se cerró. */
const STATE_STYLES: Record<string, { label: string; className: string }> = {
  offline: { label: 'Fuera de línea', className: 'bg-red-500/15 text-red-400' },
  tunnel_down: { label: 'Túnel caído', className: 'bg-red-500/15 text-red-400' },
  no_internet: { label: 'Sin Internet', className: 'bg-orange-500/15 text-orange-400' },
  degraded: { label: 'WAN caída', className: 'bg-amber-500/15 text-amber-400' },
  failover: { label: 'Por WAN de respaldo', className: 'bg-sky-500/15 text-sky-400' },
}
const RECOVERED_STYLE = { label: 'Recuperado', className: 'bg-emerald-500/15 text-emerald-400' }

function currentState(e: AlertEvent): { label: string; className: string } {
  if (e.resolved_at) return RECOVERED_STYLE
  const status = typeof e.details?.status === 'string' ? e.details.status : null
  if (status && STATE_STYLES[status]) return STATE_STYLES[status]
  return { label: ALERT_TYPE_LABELS[e.alert_type] ?? e.alert_type, className: 'bg-secondary text-muted-foreground' }
}

const TIMELINE_HOURS = 24
const TIMELINE_BUCKETS = 48
const TICK_EVERY_HOURS = 4

function formatClock(iso: string, hour12: boolean): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12 })
}
const BUCKET_COLOR = { critical: 'bg-red-500', warning: 'bg-amber-400', info: 'bg-sky-400' } as const

/** Línea de tiempo de eventos de las últimas 24 h: cada barra es un intervalo, con su conteo al pasar el cursor. */
function AlertTimelineStrip() {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const { data } = useQuery({
    queryKey: ['alert-timeline', TIMELINE_HOURS, TIMELINE_BUCKETS],
    queryFn: () => getAlertTimeline(TIMELINE_HOURS, TIMELINE_BUCKETS),
    refetchInterval: 30_000,
  })
  const buckets = data?.buckets ?? []
  const peak = Math.max(1, ...buckets.map((b) => b.total))
  const periodTotal = buckets.reduce((sum, b) => sum + b.total, 0)

  return (
    <div className="px-4 pt-4 pb-3 border-b border-border/50">
      <div className="flex items-center justify-between mb-2 text-xs text-muted-foreground">
        <span>Eventos de las últimas {TIMELINE_HOURS} h</span>
        <span className="font-mono">{periodTotal} en el periodo</span>
      </div>
      <div className="relative flex items-end gap-px h-16">
        {buckets.map((b) => {
          const dominant = b.critical ? 'critical' : b.warning ? 'warning' : b.info ? 'info' : null
          return (
            <div key={b.start} className="group relative flex-1 h-full flex items-end">
              {dominant ? (
                <div
                  className={cn('w-full rounded-sm', BUCKET_COLOR[dominant])}
                  style={{ height: `${Math.max(12, (b.total / peak) * 100)}%` }}
                />
              ) : (
                <div className="w-full h-px bg-border" />
              )}
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap glass-card px-2.5 py-1.5 text-[11px] shadow-xl group-hover:block">
                <p className="font-mono text-muted-foreground">{formatDateTime(b.start, dateFormat, timeFormat)}</p>
                <p className="font-semibold text-foreground">{b.total} {b.total === 1 ? 'evento' : 'eventos'}</p>
                {b.total > 0 && (
                  <p className="text-muted-foreground">{b.critical} críticos · {b.warning} avisos · {b.info} info</p>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div className="relative mt-1 h-4 text-[10px] font-mono text-muted-foreground">
        {buckets.length > 0 && Array.from({ length: TIMELINE_HOURS / TICK_EVERY_HOURS + 1 }, (_, k) => {
          const index = k * (buckets.length / (TIMELINE_HOURS / TICK_EVERY_HOURS))
          const isEnd = k === TIMELINE_HOURS / TICK_EVERY_HOURS
          const label = isEnd ? 'Ahora' : formatClock(buckets[Math.min(index, buckets.length - 1)].start, timeFormat === '12H')
          const align = k === 0 ? '' : isEnd ? '-translate-x-full' : '-translate-x-1/2'
          return (
            <span key={k} className={cn('absolute top-0 whitespace-nowrap', align)} style={{ left: `${(k / (TIMELINE_HOURS / TICK_EVERY_HOURS)) * 100}%` }}>
              {label}
            </span>
          )
        })}
      </div>
    </div>
  )
}

function EventsTable() {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const queryClient = useQueryClient()
  // Una sola lista: activas y resueltas juntas, de la más reciente a la más antigua.
  const state = 'all' as const
  // No leídos al entrar: se resaltan durante esta visita aunque ya estén marcados como leídos.
  const [visitUnread, setVisitUnread] = useState<Set<string>>(new Set())
  const markedRead = useRef(false)
  const markRead = useMutation({
    mutationFn: markAlertFeedRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['alert-feed'] }),
  })
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [alertType, setAlertType] = useState('')
  const [review, setReview] = useState<ReviewStatus | ''>('')
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search)
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['alert-events', state, debounced, alertType, review, page],
    queryFn: () => listAlertEvents({
      state, search: debounced.trim() || undefined, alert_type: alertType || undefined,
      review_status: review || undefined, page, page_size: PAGE_SIZE,
    }),
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
    placeholderData: (prev) => prev,
  })

  // Al abrir: guarda lo no leído de la primera carga y marca todo como leído.
  useEffect(() => {
    if (!data || markedRead.current) return
    markedRead.current = true
    setVisitUnread(new Set(data.items.filter((e) => e.unread).map((e) => e.id)))
    markRead.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const items = data?.items ?? []
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="glass-card overflow-hidden">
      <div className="flex flex-col lg:flex-row gap-3 p-4 border-b border-border/50">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por equipo, AP, cliente o título..."
            className="input-field pl-9"
          />
        </div>
        <select value={alertType} onChange={(e) => { setAlertType(e.target.value); setPage(1) }} className="input-field lg:w-56">
          <option value="">Todos los tipos</option>
          {Object.entries(ALERT_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={review} onChange={(e) => { setReview(e.target.value as ReviewStatus | ''); setPage(1) }} className="input-field lg:w-44">
          <option value="">Toda revisión</option>
          {Object.entries(REVIEW_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <AlertTimelineStrip />

      {isLoading ? (
        <div className="p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm">
          <Loader2 className="w-4 h-4 animate-spin" /> Cargando alertas...
        </div>
      ) : items.length === 0 ? (
        <div className="p-12 text-center">
          <ShieldCheck className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
          <p className="text-sm text-foreground font-medium">No hay notificaciones</p>
          <p className="text-xs text-muted-foreground mt-1">
            Aquí aparecerán los avisos de equipos, enlaces y respaldos cuando ocurran.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border/50">
                <th className="px-4 py-2.5 font-semibold">Alerta</th>
                <th className="px-4 py-2.5 font-semibold">Estado actual</th>
                <th className="px-4 py-2.5 font-semibold">Inicio</th>
                <th className="px-4 py-2.5 font-semibold">Duración</th>
                <th className="px-4 py-2.5 font-semibold">Seguimiento</th>
                <th className="px-2 py-2.5" />
              </tr>
            </thead>
            <tbody className={cn(isFetching && 'opacity-70 transition-opacity')}>
              {items.map((e) => {
                const link = entityLink(e)
                const detail = detailText(e)
                const path = timelinePath(e)
                const open = expanded === e.id
                return (
                  <Fragment key={e.id}>
                    <tr
                      className={cn(
                        'border-b border-border/30 hover:bg-secondary/20 align-top cursor-pointer',
                        open && 'bg-secondary/20',
                        visitUnread.has(e.id) && 'bg-brand-500/5',
                      )}
                      onClick={() => setExpanded(open ? null : e.id)}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-2.5">
                          <span className={cn('mt-1.5 w-2 h-2 rounded-full shrink-0', e.resolved_at ? 'bg-emerald-500' : (SEVERITY_DOT[e.severity] ?? 'bg-sky-500'))} />
                          <div className="min-w-0">
                            <p className="text-foreground font-medium flex items-center gap-2">
                              {e.title}
                              {visitUnread.has(e.id) && (
                                <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-brand-500/15 text-brand-400">Nueva</span>
                              )}
                            </p>
                            {link ? (
                              <Link to={link} onClick={(ev) => ev.stopPropagation()} className="text-xs text-brand-400 hover:underline">{e.entity_name}</Link>
                            ) : (
                              <span className="text-xs text-muted-foreground">{e.entity_name}</span>
                            )}
                            {path && <p className="text-[11px] text-muted-foreground mt-0.5">{path}</p>}
                            {detail && <p className="text-xs text-muted-foreground mt-0.5 max-w-md">{detail}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {(() => {
                          const state = currentState(e)
                          return (
                            <div className="flex flex-col gap-1 items-start">
                              <span className={cn('px-2 py-0.5 rounded-md font-medium', state.className)}>{state.label}</span>
                              <span className="text-[10px] text-muted-foreground">{ALERT_TYPE_LABELS[e.alert_type] ?? e.alert_type}</span>
                            </div>
                          )
                        })()}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateTime(e.started_at, dateFormat, timeFormat)}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {e.resolved_at ? (
                          <span className="inline-flex flex-col">
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {e.timeline?.[e.timeline.length - 1]?.label ?? 'Recuperado'} tras {formatDuration(e.started_at, e.resolved_at)}
                            </span>
                            <span className="text-muted-foreground">{formatDateTime(e.resolved_at, dateFormat, timeFormat)}</span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{formatDuration(e.started_at, null)}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <div className="flex flex-col gap-1">
                          <span className={cn(
                            e.review_status === 'reviewed' && 'text-emerald-400',
                            e.review_status === 'in_progress' && 'text-sky-400',
                            e.review_status === 'pending' && 'text-amber-400',
                          )}
                          >
                            {e.review_status === 'reviewed' ? `Revisada por ${e.reviewed_by}` : REVIEW_LABELS[e.review_status]}
                          </span>
                          {e.acknowledged_by && e.review_status !== 'reviewed' && (
                            <span className="inline-flex items-center gap-1 text-muted-foreground"><Hand className="w-3 h-3" /> {e.acknowledged_by}</span>
                          )}
                          <span className="inline-flex items-center gap-2 text-muted-foreground">
                            {e.notified && <span className="inline-flex items-center gap-1" title="Notificada"><Send className="w-3 h-3" /></span>}
                            {e.notes_count > 0 && <span className="inline-flex items-center gap-1"><MessageSquare className="w-3 h-3" /> {e.notes_count}</span>}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-3 text-muted-foreground">
                        <ChevronDown className={cn('w-4 h-4 transition-transform', open && 'rotate-180')} />
                      </td>
                    </tr>
                    {open && (
                      <tr className="border-b border-border/30">
                        <td colSpan={6} className="p-0">
                          <AlertEventDetailPanel eventId={e.id} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between px-4 py-3 border-t border-border/50 text-xs text-muted-foreground">
          <span>{total} alertas · página {page} de {pages}</span>
          <div className="flex gap-1">
            <button type="button" className="btn-secondary px-2 py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button type="button" className="btn-secondary px-2 py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function SummaryChip({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="glass-card px-4 py-3 min-w-[120px]">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={cn('text-2xl font-bold', tone)}>{value}</p>
    </div>
  )
}

export function NotificationsPage() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const { data: summary } = useQuery({
    queryKey: ['alert-summary'],
    queryFn: getAlertSummary,
    refetchInterval: 30_000,
  })

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            {summary?.active ? <BellRing className="w-6 h-6 text-amber-400" /> : <Bell className="w-6 h-6 text-brand-400" />}
            Notificaciones
          </h1>
          <p className="mt-1 text-xs text-muted-foreground max-w-2xl">
            Avisos operativos de routers, balanceadores, APs, salud de equipos, respaldos y tráfico.
            Abre un aviso para ver su línea de tiempo, tomarlo o cerrar su revisión.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-3 overflow-x-auto">
            <SummaryChip label="Activas" value={summary?.active ?? 0} tone="text-foreground" />
            <SummaryChip label="Críticas" value={summary?.critical ?? 0} tone="text-red-400" />
            <SummaryChip label="Advertencias" value={summary?.warning ?? 0} tone="text-amber-400" />
            <SummaryChip label="Por revisar" value={summary?.pending_review ?? 0} tone="text-sky-400" />
          </div>
          {isAdmin && (
            <Link
              to="/settings?tab=notifications_alerts"
              className="btn-secondary text-xs py-2 px-3 shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Configurar notificaciones
            </Link>
          )}
        </div>
      </div>

      <EventsTable />
    </div>
  )
}
