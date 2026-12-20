import { useQuery } from '@tanstack/react-query'
import { ClipboardList } from 'lucide-react'
import api from '@/services/api'
import { describeEvent } from '../eventDescription'
import { AUDIT_META } from '../tabs/HistoryTab'

interface AuditEntry {
  id: string
  action: string
  user_name: string | null
  detail: Record<string, unknown> | null
  created_at: string
}

const LIMIT = 6

/** Últimos eventos del router: atajo al Historial. */
export function RecentActivityCard({ routerId, pollingPaused, onOpenHistory }: { routerId: string; pollingPaused: boolean; onOpenHistory: () => void }) {
  const { data } = useQuery<{ items: AuditEntry[]; total: number }>({
    queryKey: ['router-audit-recent', routerId],
    queryFn: async () => (await api.get('/audit-logs', { params: { entity_id: routerId, skip: 0, limit: LIMIT } })).data,
    refetchInterval: pollingPaused ? false : 30_000,
  })

  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400">
          <ClipboardList className="h-4 w-4" /> Actividad reciente
        </h3>
        <button type="button" onClick={onOpenHistory} className="text-xs text-brand-400 hover:underline">Ver historial</button>
      </div>

      {!data || data.items.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Todavía no hay eventos de este router.</p>
      ) : (
        <ul className="divide-y divide-border/30">
          {data.items.map((entry) => {
            const meta = AUDIT_META[entry.action]
            const first = describeEvent(entry.action, entry.detail)[0]
            return (
              <li key={entry.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{meta?.label ?? entry.action}</p>
                  {first && <p className="truncate text-[11px] text-muted-foreground">{first}</p>}
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {new Date(entry.created_at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </p>
                  <p className="text-[10px] text-muted-foreground">{entry.user_name ?? 'Sistema'}</p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
