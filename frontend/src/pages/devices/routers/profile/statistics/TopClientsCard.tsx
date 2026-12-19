import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trophy } from 'lucide-react'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { RouterStats } from './statsTypes'

const ROW_LIMIT_OPTIONS = [10, 20] as const
type RowLimit = (typeof ROW_LIMIT_OPTIONS)[number]

interface TopClientsCardProps {
  top: RouterStats['top'] | undefined
  periodLabel: string
  isLoading: boolean
}

/** Clientes con más consumo del periodo y su peso sobre el total del router. */
export function TopClientsCard({ top, periodLabel, isLoading }: TopClientsCardProps) {
  const navigate = useNavigate()
  const [limit, setLimit] = useState<RowLimit>(10)
  const visibleClients = top?.clients.slice(0, limit) ?? []

  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Trophy className="h-4 w-4 text-brand-400" /> Mayores consumos · {periodLabel}
          </h3>
          {top?.ready && <p className="text-[11px] text-muted-foreground">Total del router: {formatBytes(top.total_bytes)}</p>}
        </div>
        <div className="inline-flex shrink-0 rounded-lg border border-border bg-secondary/30 p-0.5" role="group" aria-label="Cantidad de filas">
          {ROW_LIMIT_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={limit === option}
              onClick={() => setLimit(option)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${limit === option
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Calculando consumos…</p>
      ) : !top?.ready || visibleClients.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          Todavía no hay consumo registrado en este periodo. Aparecerá cuando el router envíe tráfico por cliente.
        </p>
      ) : (
        <ol className="space-y-2.5">
          {visibleClients.map((client, index) => (
            <li key={client.client_id}>
              <button
                type="button"
                onClick={() => navigate(`/clients/${client.client_id}`)}
                className="w-full text-left rounded-md px-1 py-0.5 hover:bg-secondary/40 transition-colors"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-sm font-medium text-foreground">
                    <span className="mr-2 font-mono text-xs text-muted-foreground">{index + 1}</span>{client.name}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-foreground">
                    {formatBytes(client.total_bytes)} <span className="text-muted-foreground">· {client.share_pct}%</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary/60">
                  <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, client.share_pct)}%` }} />
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{client.plan_name ?? 'Sin plan'}</p>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
