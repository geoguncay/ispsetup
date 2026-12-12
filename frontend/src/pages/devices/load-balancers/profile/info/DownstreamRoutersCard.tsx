import { Link } from 'react-router-dom'
import { Waypoints } from 'lucide-react'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { useLbOverview } from './useLbOverview'

type BadgeStatus = Parameters<typeof RouterStatusBadge>[0]['status']

/** Routers que declaran colgar de este balanceador, con su estado, IP en la LAN y clientes. */
export function DownstreamRoutersCard({ lbId, pollingPaused, onOpenTopology }: { lbId: string; pollingPaused: boolean; onOpenTopology: () => void }) {
  const { data, isLoading } = useLbOverview(lbId, pollingPaused)
  const routers = data?.routers ?? []
  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400"><Waypoints className="h-4 w-4" /> Routers conectados</h3>
        <button type="button" onClick={onOpenTopology} className="text-xs text-brand-400 hover:underline">Ver topología</button>
      </div>
      {isLoading ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Cargando…</p>
      ) : routers.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">
          Ningún router declara colgar de este balanceador. Se indica en el perfil de cada router, en «Conectado a».
        </p>
      ) : (
        <ul className="divide-y divide-border/30">
          {routers.map((router) => {
            const networkIp = router.link_info?.child_ip || router.lan_ip || router.ip
            const showMgmt = networkIp !== router.ip
            return (
              <li key={router.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link to={`/routers/${router.id}`} className="truncate text-sm font-semibold text-foreground hover:underline">{router.name}</Link>
                    {router.link_info?.lan_name && (
                      <span className="rounded border border-violet-400/30 bg-violet-500/10 px-1.5 py-0.5 text-[10px] text-violet-300">
                        {router.link_info.lan_name}
                      </span>
                    )}
                    <AccessTypeBadge type={router.access_type} />
                  </div>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {networkIp}
                    {showMgmt && ` (gestión: ${router.ip})`}
                    {' · '}
                    {router.clients} cliente{router.clients === 1 ? '' : 's'} ({router.static} estáticos · {router.pppoe} PPPoE)
                  </p>
                </div>
                {router.status && <RouterStatusBadge status={router.status as BadgeStatus} size="sm" />}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
