/**
 * Tarjeta KPI y barra de participación para los reportes.
 */
import { Receipt, TrendingUp, TrendingDown } from 'lucide-react'
// ── Tarjeta KPI ──────────────────────────────────────────────────────────────
export function KpiCard({
  label,
  value,
  icon: Icon,
  accent,
  sublabel,
  trend,
}: {
  label: string
  value: string
  icon: typeof Receipt
  accent?: string
  sublabel?: string
  trend?: { value: number | null; suffix?: string }
}) {
  const trendVal = trend?.value
  return (
    <div className="glass-card p-4 flex flex-col justify-between">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground min-w-0">
          <Icon className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate">{label}</span>
        </div>
        {trendVal !== undefined && trendVal !== null && (
          <span
            className={`inline-flex items-center gap-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded-md ${
              trendVal >= 0
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-red-500/15 text-red-400'
            }`}
          >
            {trendVal >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {trendVal >= 0 ? '+' : ''}{trendVal.toFixed(1)}%
          </span>
        )}
      </div>
      <div className={`text-lg sm:text-xl font-bold mt-1.5 font-mono ${accent ?? 'text-foreground'}`}>
        {value}
      </div>
      {sublabel && (
        <p className="text-[11px] text-muted-foreground mt-1 truncate">{sublabel}</p>
      )}
    </div>
  )
}

// ── Barra de participación % ─────────────────────────────────────────────────
export function ShareBar({ pct, color = 'bg-brand-500' }: { pct: number; color?: string }) {
  const clamped = Math.max(0, Math.min(100, pct))
  return (
    <div className="flex items-center gap-2 justify-end min-w-[90px]">
      <div className="w-14 h-1.5 bg-secondary/40 rounded-full overflow-hidden hidden sm:block">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${clamped}%` }} />
      </div>
      <span className="font-mono text-xs text-muted-foreground w-10 text-right">{pct.toFixed(1)}%</span>
    </div>
  )
}
