import { Network } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { PortStatusBadge } from '../PortStatusBadge'
import { wanRoleLabels } from '../wanRoles'
import type { LbInterface, LoadBalancer } from '../types'

/** Estado de cada enlace WAN de un vistazo; el detalle completo está en Balanceo. */
export function WanSummaryCard({ lb, interfaces, onOpen }: { lb: LoadBalancer; interfaces: LbInterface[]; onOpen: () => void }) {
  const links = lb.wan_links ?? []
  const roles = wanRoleLabels(lb.algorithm || 'pcc', links)
  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400"><Network className="h-4 w-4" /> Enlaces WAN</h3>
        <button type="button" onClick={onOpen} className="text-xs text-brand-400 hover:underline">Ver balanceo</button>
      </div>
      {links.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">No hay enlaces WAN configurados. Se configuran con el botón Balancear.</p>
      ) : (
        <ul className="divide-y divide-border/30">
          {links.map((link, index) => {
            const iface = interfaces.find((i) => i.name === link.interface)
            return (
              <li key={link.interface} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">{link.name || link.interface}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{link.interface}{iface?.address ? ` · ${iface.address}` : ''} · {roles[index]}</p>
                </div>
                <div className="shrink-0 space-y-1 text-right">
                  {iface ? <PortStatusBadge running={iface.running} disabled={iface.disabled} /> : <span className="text-[10px] text-muted-foreground">Sin detectar</span>}
                  {/* <p className="font-mono text-[11px] text-muted-foreground">
                    {iface?.running ? `↓ ${formatSpeed(iface.rx_rate)} · ↑ ${formatSpeed(iface.tx_rate)}` : '—'}
                  </p> */}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
