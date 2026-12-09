import { Cable } from 'lucide-react'
import { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import { Sparkline } from '@/pages/devices/load-balancers/profile/statistics/Sparkline'
import { ROLE_CLASS, ROLE_LABEL, type InterfaceRates, type RouterTopology } from '../topologyTypes'

interface InterfacesCardProps {
  ports: RouterTopology['ports'] | undefined
  rates: InterfaceRates
  history: Record<string, TrafficDataPoint[]>
}

/** Puertos físicos del router con su tasa en vivo y la tendencia desde que se abrió la página. */
export function InterfacesCard({ ports, rates, history }: InterfacesCardProps) {
  const visible = (ports ?? []).filter((port) => !port.disabled)
  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Cable className="h-4 w-4 text-brand-400" /> Interfaces
        </h3>
        <p className="text-[11px] text-muted-foreground">Tasa en vivo; la tendencia cubre desde que abriste esta página.</p>
      </div>

      {visible.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">No se pudo leer la lista de puertos del router.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {visible.map((port) => {
            const rate = rates[port.name]
            const series = history[port.name] ?? []
            return (
              <li key={port.name} className="rounded-lg border border-border/50 bg-secondary/20 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-sm font-semibold text-foreground">{port.name}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${ROLE_CLASS[port.role]}`}>
                    {ROLE_LABEL[port.role]}
                  </span>
                </div>
                <p className="text-[11px]">
                  <span className={port.running ? 'text-emerald-400' : 'text-muted-foreground'}>
                    {port.running ? 'Con enlace' : 'Sin enlace'}
                  </span>
                </p>
                <p className="font-mono text-xs text-foreground">
                  {rate ? `↓ ${formatSpeed(rate.rx_rate)} · ↑ ${formatSpeed(rate.tx_rate)}` : <span className="text-muted-foreground">—</span>}
                </p>
                {series.length > 1 && <Sparkline data={series} />}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
