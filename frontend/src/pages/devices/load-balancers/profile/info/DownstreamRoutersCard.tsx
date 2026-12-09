import { Link } from 'react-router-dom'
import { Waypoints } from 'lucide-react'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { useLbOverview } from './useLbOverview'

type BadgeStatus = Parameters<typeof RouterStatusBadge>[0]['status']

/** Routers que declaran colgar de este balanceador, con su estado y clientes. */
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
          {routers.map((router) => (
            <li key={router.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <Link to={`/routers/${router.id}`} className="truncate text-sm font-semibold text-foreground hover:underline">{router.name}</Link>
                <p className="font-mono text-[11px] text-muted-foreground">
                  {router.ip} · {router.clients} cliente{router.clients === 1 ? '' : 's'} ({router.static} estáticos · {router.pppoe} PPPoE)
                </p>
              </div>
              {router.status && <RouterStatusBadge status={router.status as BadgeStatus} size="sm" />}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
