/**
 * Resumen de cobros por cobrador.
 */
import { Dispatch, SetStateAction } from 'react'
import { Users } from 'lucide-react'
import type { CollectorSummary } from '../paymentsTypes'
interface PaymentsCollectorsSectionProps {
  collectorId: string
  collectors: CollectorSummary[]
  money: (value: number) => string
  setCollectorId: Dispatch<SetStateAction<string>>
  setPage: Dispatch<SetStateAction<number>>
}

export function PaymentsCollectorsSection({ collectorId, collectors, money, setCollectorId, setPage }: PaymentsCollectorsSectionProps) {
  return (
    <>
      {/* ── Resumen por cobrador ── */}
      {collectors.length > 0 && (
        <div className="glass-card px-4 py-2.5 flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5 mr-1">
            <Users className="w-3.5 h-3.5 text-brand-400" />
            Por cobrador:
          </span>
          {collectors.map((col) => {
            const clickable = Boolean(col.user_id)
            const active = clickable && collectorId === col.user_id
            return (
              <button
                key={col.user_id ?? 'system'}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (!col.user_id) return
                  setCollectorId(active ? '' : col.user_id)
                  setPage(1)
                }}
                className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-xs border transition-colors ${
                  active
                    ? 'bg-brand-500/20 border-brand-500/40 text-brand-300'
                    : clickable
                      ? 'bg-secondary/20 border-border/50 text-muted-foreground hover:text-foreground hover:bg-secondary/40 cursor-pointer'
                      : 'bg-secondary/10 border-border/40 text-muted-foreground cursor-default'
                }`}
              >
                <span className="font-medium text-foreground">{col.user_name}</span>
                <span className="font-mono font-bold text-emerald-400">{money(col.total)}</span>
                <span className="text-[10px] text-muted-foreground">({col.count})</span>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}
