import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw, Wifi, ShieldOff, ShieldCheck, Pencil, UserPlus, Ticket, Router, History } from 'lucide-react'
import type { ComponentType } from 'react'
import api from '@/services/api'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { formatDate, formatTime } from '@/lib/utils'
import { PaginationBar } from '@/pages/devices/shared/PaginationBar'
import type { ClientPlan } from '../types'

const PAGE_SIZE = 10

type Category = 'plans' | 'suspensions' | 'changes'

interface TimelineEvent {
  id: string
  at: string
  category: Category
  icon: ComponentType<{ className?: string }>
  tone: string
  title: string
  detail?: string
  actor?: string
}

const FILTERS: Array<{ id: 'all' | Category; label: string }> = [
  { id: 'all', label: 'Todo' },
  { id: 'plans', label: 'Planes' },
  { id: 'suspensions', label: 'Suspensiones' },
  { id: 'changes', label: 'Cambios' },
]

// Acciones de auditoría que ya se muestran desde su propia fuente (planes y suspensiones).
const COVERED_ACTIONS = new Set(['SUSPEND_CLIENT', 'ACTIVATE_CLIENT', 'ASSIGN_PLAN'])

const AUDIT_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  CREATE_CLIENT: UserPlus,
  UPDATE_CLIENT: Pencil,
  CREATE_TICKET: Ticket,
  SYNC_CLIENT: Router,
  ROUTER_CLIENT_SYNC: Router,
}

interface HistoryTabProps {
  clientId: string | undefined
  suspensionHistory: any[]
  isLoadingSuspensions: boolean
}

/** Línea de tiempo unificada: planes asignados, suspensiones/reactivaciones y cambios registrados en auditoría. */
export function HistoryTab({ clientId: id, suspensionHistory, isLoadingSuspensions }: HistoryTabProps) {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [filter, setFilter] = useState<'all' | Category>('all')
  const [page, setPage] = useState(1)

  const { data: planHistory = [], isLoading: isLoadingPlans } = useQuery<ClientPlan[]>({
    queryKey: ['client-plans', id],
    queryFn: async () => (await api.get(`/clients/${id}/plans`)).data,
  })

  // La auditoría solo la ve un administrador: si falla (403), la línea de tiempo sigue con las otras fuentes.
  const { data: auditLogs = [], isLoading: isLoadingAudit } = useQuery<any[]>({
    queryKey: ['client-audit', id],
    queryFn: async () => {
      try {
        const { data } = await api.get('/audit-logs', { params: { entity_type: 'Client', entity_id: id, limit: 200 } })
        return data.items
      } catch {
        return []
      }
    },
    retry: false,
  })

  const events: TimelineEvent[] = [
    ...planHistory.map((p): TimelineEvent => ({
      id: `plan-${p.id}`,
      at: p.fecha_inicio,
      category: 'plans',
      icon: Wifi,
      tone: 'text-brand-400 bg-brand-500/10 border-brand-500/25',
      title: `Plan asignado: ${p.plan?.name ?? 'Plan eliminado'}`,
      detail: p.plan
        ? `${p.plan.speed_down_mbps}/${p.plan.speed_up_mbps} Mbps · $${Number(p.plan.price).toFixed(2)}/mes · ${
          p.fecha_fin ? `hasta ${formatDate(p.fecha_fin, dateFormat)}` : 'vigente'
        }`
        : undefined,
    })),
    ...suspensionHistory.flatMap((s): TimelineEvent[] => {
      const actor = s.user_name ? `${s.user_name} (manual)` : 'Sistema'
      const out: TimelineEvent[] = [{
        id: `susp-${s.id}`,
        at: s.suspended_at,
        category: 'suspensions',
        icon: ShieldOff,
        tone: 'text-rose-400 bg-rose-500/10 border-rose-500/25',
        title: 'Cliente suspendido',
        detail: s.reason,
        actor,
      }]
      if (s.reactivated_at) {
        out.push({
          id: `react-${s.id}`,
          at: s.reactivated_at,
          category: 'suspensions',
          icon: ShieldCheck,
          tone: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25',
          title: 'Cliente reactivado',
        })
      }
      return out
    }),
    ...auditLogs
      .filter((a) => !COVERED_ACTIONS.has(a.action))
      .map((a): TimelineEvent => ({
        id: `audit-${a.id}`,
        at: a.created_at,
        category: 'changes',
        icon: AUDIT_ICONS[a.action] ?? History,
        tone: 'text-muted-foreground bg-secondary border-border',
        title: a.detail?.summary ?? a.action,
        detail: Array.isArray(a.detail?.fields_changed) ? `Campos: ${a.detail.fields_changed.join(', ')}` : undefined,
        actor: a.user_name ?? undefined,
      })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())

  const visible = filter === 'all' ? events : events.filter((e) => e.category === filter)
  // Si cambian los datos y la página actual ya no existe, se muestra la última.
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visible.length / PAGE_SIZE)))
  const pageEvents = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const loading = isLoadingPlans || isLoadingSuspensions || isLoadingAudit

  return (
    <div className="space-y-4 font-sans">
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => { setFilter(f.id); setPage(1) }}
            className={`px-3 py-1 text-xs font-semibold rounded-full border transition-all ${filter === f.id
              ? 'bg-brand-500/15 text-brand-400 border-brand-500/30'
              : 'text-muted-foreground border-border hover:text-foreground'
              }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-center py-6 text-xs text-muted-foreground flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" /> Cargando historial...
        </div>
      ) : visible.length === 0 ? (
        <p className="text-center py-6 text-sm text-muted-foreground">Sin eventos en el historial.</p>
      ) : (
        <ol className="relative ml-4 border-l border-border/60 space-y-5">
          {pageEvents.map((e) => {
            const Icon = e.icon
            return (
              <li key={e.id} className="relative pl-6">
                <span className={`absolute -left-[13px] top-0 flex h-6 w-6 items-center justify-center rounded-full border ${e.tone}`}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="text-sm font-semibold text-foreground">{e.title}</span>
                  <span className="text-[11px] font-mono text-muted-foreground">
                    {formatDate(e.at, dateFormat)} {formatTime(e.at, timeFormat)}
                  </span>
                </div>
                {e.detail && <p className="mt-0.5 text-xs text-muted-foreground">{e.detail}</p>}
                {e.actor && <p className="mt-0.5 text-[11px] text-muted-foreground/80">Por {e.actor}</p>}
              </li>
            )
          })}
        </ol>
      )}

      {!loading && (
        <PaginationBar page={currentPage} pageSize={PAGE_SIZE} total={visible.length} noun="eventos" onPageChange={setPage} />
      )}
    </div>
  )
}
