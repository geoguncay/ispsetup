import { ClipboardList } from 'lucide-react'
import { KIND_CLASSES, KIND_LABELS, useHistoryRows } from '../historyRows'

const LIMIT = 6

/** Últimos eventos del balanceador (conexión, puertos y scripts): atajo al Historial. */
export function RecentActivityCard({ lbId, pollingPaused, onOpenHistory }: { lbId: string; pollingPaused: boolean; onOpenHistory: () => void }) {
  const rows = useHistoryRows(lbId, pollingPaused).slice(0, LIMIT)
  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400"><ClipboardList className="h-4 w-4" /> Actividad reciente</h3>
        <button type="button" onClick={onOpenHistory} className="text-xs text-brand-400 hover:underline">Ver historial</button>
      </div>
      {rows.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Todavía no hay eventos de este balanceador.</p>
      ) : (
        <ul className="divide-y divide-border/30">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${KIND_CLASSES[row.kind]}`}>{KIND_LABELS[row.kind]}</span>
                  {row.subject && <span className="font-mono text-xs font-semibold text-foreground">{row.subject}</span>}
                  <span className="text-xs font-semibold text-foreground">{row.event.label}</span>
                </div>
                {row.details[0] && <p className="truncate text-[11px] text-muted-foreground">{row.details[0]}</p>}
              </div>
              <p className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {new Date(row.at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
