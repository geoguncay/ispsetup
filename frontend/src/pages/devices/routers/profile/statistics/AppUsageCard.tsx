import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AppWindow } from 'lucide-react'
import api from '@/services/api'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { StatsPeriod } from './statsTypes'
import { AppIcon } from './appIcons'

const ROW_LIMIT_OPTIONS = [10, 20] as const
type RowLimit = (typeof ROW_LIMIT_OPTIONS)[number]

export interface AppUsageRow {
  app: string
  category: string
  icon: string | null
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
}

interface AppUsageCardProps {
  routerId: string | undefined
  period: StatsPeriod
  periodLabel: string
  pollingPaused: boolean
}

/** Apps que más consumen en el router, por bytes de descarga y subida en el periodo. */
export function AppUsageCard({ routerId, period, periodLabel, pollingPaused }: AppUsageCardProps) {
  const [limit, setLimit] = useState<RowLimit>(10)
  const { data: rows = [], isLoading } = useQuery<AppUsageRow[]>({
    queryKey: ['router-app-usage', routerId, period],
    queryFn: async () => (await api.get(`/traffic/router/${routerId}/apps`, { params: { range: period } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
    enabled: Boolean(routerId),
  })

  const total = rows.reduce((sum, row) => sum + row.total_bytes, 0)
  const visibleRows = rows.slice(0, limit)

  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <AppWindow className="h-4 w-4 text-brand-400" /> Apps más usadas · {periodLabel}
          </h3>
          {total > 0 && <p className="text-[11px] text-muted-foreground">Total medido: {formatBytes(total)}</p>}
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
        <p className="py-8 text-center text-xs text-muted-foreground">Calculando uso por app…</p>
      ) : visibleRows.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          Todavía no hay uso por app en este periodo. Aparecerá cuando los clientes generen tráfico con el router.
        </p>
      ) : (
        <ol className="space-y-2.5">
          {visibleRows.map((row, index) => {
            const share = total > 0 ? (row.total_bytes / total) * 100 : 0
            return (
              <li key={`${row.app}-${index}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
                    <span className="font-mono text-xs text-muted-foreground">{index + 1}</span>
                    <AppIcon icon={row.icon} className="h-4 w-4 shrink-0 text-brand-400" />
                    <span className="truncate">{row.app}</span>
                    <span className="shrink-0 text-[11px] font-normal text-muted-foreground">{row.category}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs text-foreground">
                    {formatBytes(row.total_bytes)} <span className="text-muted-foreground">· {share.toFixed(1)}%</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary/60">
                  <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, share)}%` }} />
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  ↓ {formatBytes(row.rx_bytes)} · ↑ {formatBytes(row.tx_bytes)}
                </p>
              </li>
            )
          })}
        </ol>
      )}

    </section>
  )
}
