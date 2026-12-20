import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Waypoints } from 'lucide-react'
import api from '@/services/api'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'

type BadgeStatus = Parameters<typeof RouterStatusBadge>[0]['status']
const asStatus = (status: string): BadgeStatus => status as BadgeStatus
import { UPLINK_VIA_LABEL, type RouterTopology } from '../topologyTypes'

const deviceLink = (type: 'router' | 'load_balancer', id: string) => (type === 'router' ? `/routers/${id}` : `/load-balancers/${id}`)

/** Dónde está el router en la red: salidas a Internet, equipo del que cuelga y equipos que cuelgan de él. */
export function NetworkCard({ routerId, pollingPaused, onOpenTopology }: {
  routerId: string
  pollingPaused: boolean
  onOpenTopology: () => void
}) {
  const { data, isLoading, isError } = useQuery<RouterTopology>({
    queryKey: ['router-topology', routerId],
    queryFn: async () => (await api.get(`/routers/${routerId}/topology`)).data,
    refetchInterval: pollingPaused ? false : 30_000,
    retry: false,
  })
  const portByName = new Map((data?.ports ?? []).map((port) => [port.name, port]))

  return (
    <section className="glass-card p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-brand-400">
          <Waypoints className="h-4 w-4" /> Red
        </h3>
        <button type="button" onClick={onOpenTopology} className="text-xs text-brand-400 hover:underline">Ver topología</button>
      </div>

      {isLoading ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Leyendo la red del router…</p>
      ) : isError || !data ? (
        <p className="py-4 text-center text-xs text-muted-foreground">No se pudo leer la red: el router no responde ahora.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div>
            <span className="block text-xs text-muted-foreground">Conectado a</span>
            {data.upstream ? (
              <span className="flex items-center gap-2">
                <Link to={deviceLink(data.upstream.type, data.upstream.id)} className="font-medium text-foreground hover:underline">{data.upstream.name}</Link>
                {data.upstream.status && <RouterStatusBadge status={asStatus(data.upstream.status)} size="sm" />}
              </span>
            ) : (
              <span className="text-muted-foreground">Sin definir</span>
            )}
          </div>

          <div>
            <span className="block text-xs text-muted-foreground">Salidas a Internet</span>
            {data.uplinks.length === 0 ? (
              <span className="text-muted-foreground">No se detectó ninguna</span>
            ) : (
              <ul className="mt-1 space-y-1">
                {data.uplinks.map((uplink) => {
                  const up = portByName.get(uplink.state_port ?? uplink.interface)?.running
                  return (
                    <li key={uplink.interface} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-foreground">{uplink.interface}</span>
                      <span className="text-muted-foreground">{UPLINK_VIA_LABEL[uplink.via]}{uplink.addresses[0] ? ` · ${uplink.addresses[0]}` : ''}</span>
                      <span className={up === false ? 'text-red-400' : up ? 'text-emerald-400' : 'text-muted-foreground'}>
                        {up === false ? 'Sin enlace' : up ? 'Con enlace' : '—'}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div>
            <span className="block text-xs text-muted-foreground">Equipos que cuelgan de este router</span>
            {data.downstream.length === 0 ? (
              <span className="text-muted-foreground">Ninguno</span>
            ) : (
              <ul className="mt-1 space-y-1">
                {data.downstream.map((child) => (
                  <li key={child.id} className="flex items-center justify-between gap-2 text-xs">
                    <Link to={deviceLink(child.type, child.id)} className="font-medium text-foreground hover:underline">{child.name}</Link>
                    {child.status && <RouterStatusBadge status={asStatus(child.status)} size="sm" />}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {data.alerts.length > 0 && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              {data.alerts[0].message}{data.alerts.length > 1 ? ` (+${data.alerts.length - 1} más)` : ''}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
