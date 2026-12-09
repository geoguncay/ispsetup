import { Layers } from 'lucide-react'
import { formatMoney } from '@/pages/dashboard/format'
import type { CommercialStats } from './statsTypes'

/** Clientes activos por plan, ingreso mensual que representan y tipo de acceso. */
export function PlanMixCard({ mix }: { mix: CommercialStats['plan_mix'] | undefined }) {
  const maxClients = Math.max(1, ...(mix?.plans.map((plan) => plan.clients) ?? [1]))
  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Layers className="h-4 w-4 text-brand-400" /> Planes e ingresos
        </h3>
        {mix && (
          <p className="text-[11px] text-muted-foreground">
            {mix.active_clients} activos · {mix.suspended_clients} suspendidos · {formatMoney(mix.monthly_revenue)} al mes
          </p>
        )}
      </div>

      {!mix || mix.plans.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Este router no tiene clientes activos.</p>
      ) : (
        <>
          <ul className="space-y-2.5">
            {mix.plans.map((plan) => (
              <li key={plan.plan_name}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="truncate font-medium text-foreground">{plan.plan_name}</span>
                  <span className="shrink-0 font-mono text-xs text-foreground">
                    {plan.clients} · <span className="text-muted-foreground">{formatMoney(plan.monthly_revenue)}</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary/60">
                  <div className="h-full rounded-full bg-brand-500" style={{ width: `${(plan.clients / maxClients) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <p className="border-t border-border/40 pt-2 text-[11px] text-muted-foreground">
            Acceso: {mix.access.static} IP estática · {mix.access.pppoe} PPPoE
          </p>
        </>
      )}
    </section>
  )
}
