import type { WanShare } from './statsData'

/** Rol en Failover según la prioridad (menor = principal). */
function failoverRole(shares: WanShare[], share: WanShare): string {
  const position = [...shares].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)).indexOf(share)
  return position === 0 ? 'Principal' : `Respaldo ${position}`
}

/** Tráfico real que pasó por cada WAN frente a lo configurado. */
export function WanShareCard({ shares, periodLabel }: { shares: WanShare[]; periodLabel: string }) {
  const isPcc = shares.some((s) => s.configured_pct !== null)
  const hasData = shares.some((s) => s.actual_pct !== null)

  return (
    <section className="glass-card p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Reparto entre WAN</h3>
        <p className="text-[11px] text-muted-foreground">
          {isPcc
            ? `Barra: tráfico real ${periodLabel}. Marca blanca: lo que corresponde según el peso PCC.`
            : `Tráfico real ${periodLabel} por cada enlace en Failover.`}
        </p>
      </div>
      {!hasData ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Sin tráfico registrado en este periodo.</p>
      ) : (
        <ul className="space-y-3">
          {shares.map((share) => {
            const actual = share.actual_pct ?? 0
            const difference = share.configured_pct === null ? null : actual - share.configured_pct
            return (
              <li key={share.interface} className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="text-foreground font-medium">
                    {share.label || share.interface}
                    <span className="text-muted-foreground font-normal">
                      {' '}· {isPcc ? `peso ${share.weight}` : failoverRole(shares, share)}
                    </span>
                  </span>
                  <span className="font-mono text-foreground">
                    {actual}%
                    {difference !== null && (
                      <span className="text-muted-foreground">
                        {' '}de {share.configured_pct}% ({difference >= 0 ? '+' : ''}{difference.toFixed(1)})
                      </span>
                    )}
                  </span>
                </div>
                <div className="relative h-2.5 rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-brand-500" style={{ width: `${actual}%` }} />
                  {share.configured_pct !== null && (
                    <span
                      className="absolute -top-1 h-[18px] w-0.5 -translate-x-1/2 bg-foreground"
                      style={{ left: `${share.configured_pct}%` }}
                      title={`Configurado: ${share.configured_pct}%`}
                    />
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
