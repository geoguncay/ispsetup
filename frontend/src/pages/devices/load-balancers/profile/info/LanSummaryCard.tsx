import { Router as RouterIcon } from 'lucide-react'
import type { LoadBalancer } from '../types'

/** Redes LAN que sirve el balanceador, con su dirección y DHCP. */
export function LanSummaryCard({ lb, onOpen }: { lb: LoadBalancer; onOpen: () => void }) {
  const lans = lb.network_config?.lans ?? []
  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400"><RouterIcon className="h-4 w-4" /> Redes LAN</h3>
        <button type="button" onClick={onOpen} className="text-xs text-brand-400 hover:underline">Ver balanceo</button>
      </div>
      {lans.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">No hay redes LAN configuradas.</p>
      ) : (
        <ul className="divide-y divide-border/30">
          {lans.map((lan) => (
            <li key={`${lan.bridge_name}-${lan.address}`} className="py-2">
              <div className="flex items-center justify-between gap-3">
                <p className="truncate text-sm font-semibold text-foreground">{lan.name || lan.bridge_name || lan.interfaces.join(', ')}</p>
                <span className="font-mono text-xs text-muted-foreground">{lan.address}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {lan.interfaces.join(', ')}
                {lan.vlan_id ? ` · VLAN ${lan.vlan_id}` : ''}
                {' · '}{lan.dhcp ? `DHCP ${lan.dhcp.range_start} – ${lan.dhcp.range_end}` : 'Sin DHCP'}
                {lan.isolated ? ' · Aislada' : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
