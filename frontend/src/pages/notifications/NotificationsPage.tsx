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

/** Último estado de la línea de tiempo antes de recuperarse (p. ej. "Sin salida a Internet"). */
function worstLabel(e: AlertEvent): string | null {
  const tl = (e.timeline ?? []).filter((t) => t.severity !== 'ok')
  return tl.length > 1 ? tl.map((t) => t.label).join(' → ') : null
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
                <th className="px-4 py-2.5 font-semibold">Tipo</th>
                <th className="px-4 py-2.5 font-semibold">Inicio</th>
                <th className="px-4 py-2.5 font-semibold">Estado</th>
                <th className="px-4 py-2.5 font-semibold">Seguimiento</th>
                <th className="px-2 py-2.5" />
              </tr>
            </thead>
            <tbody className={cn(isFetching && 'opacity-70 transition-opacity')}>
              {items.map((e) => {
                const link = entityLink(e)
                const detail = detailText(e)
                const path = worstLabel(e)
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
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {ALERT_TYPE_LABELS[e.alert_type] ?? e.alert_type}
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
