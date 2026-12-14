import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, Network, RefreshCw, Router as RouterIcon, ArrowRight, Globe, Users, Split, Shield } from 'lucide-react'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { UplinkEditor } from '../UplinkEditor'
import { TopologyAlerts } from '../TopologyAlerts'
import { DetectedDevices } from '../DetectedDevices'
import api from '@/services/api'
import { formatSpeed } from '@/components/charts/TrafficChart'
import {
  ROLE_CLASS, ROLE_LABEL, UPLINK_VIA_LABEL,
  type InterfaceRates, type RouterTopology, type TopologyNeighbor, type TopologyPort,
} from '../topologyTypes'

interface TopologyTabProps {
  routerId: string | undefined
  router: {
    name: string
    ip: string
    lan_ip?: string | null
    effective_lan_ip?: string | null
    effective_access_type?: string | null
    status?: string | null
    ros_version?: string | null
    uptime?: string | null
  }
  interfaceRates: InterfaceRates
  pollingPaused: boolean
  isAdmin: boolean
}

function PortChip({ port, rates }: { port: TopologyPort; rates: InterfaceRates }) {
  const rate = rates[port.name]
  const state = port.disabled ? 'Deshabilitado' : port.running ? 'Activo' : 'Sin enlace'
  const dot = port.disabled ? 'bg-slate-500' : port.running ? 'bg-emerald-400' : 'bg-red-400'
  return (
    <div
      className={`rounded-lg border px-3 py-2 text-xs ${ROLE_CLASS[port.role]}`}
      title={[ROLE_LABEL[port.role], state, port.comment, ...port.addresses].filter(Boolean).join(' · ')}
    >
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="font-mono font-semibold">{port.name}</span>
      </div>
      <div className="mt-0.5 text-[10px] opacity-80">
        {port.running && rate ? `↓ ${formatSpeed(rate.rx_rate)} · ↑ ${formatSpeed(rate.tx_rate)}` : state}
      </div>
    </div>
  )
}

const NEIGHBOR_STATUS = ['online', 'offline', 'tunnel_down', 'degraded', 'no_internet', 'unknown'] as const

function NeighborCard({ neighbor, to }: { neighbor: TopologyNeighbor; to?: string }) {
  const status = (NEIGHBOR_STATUS as readonly string[]).includes(neighbor.status ?? '') ? neighbor.status as typeof NEIGHBOR_STATUS[number] : 'unknown'
  const primaryIp = neighbor.link_info?.child_ip || neighbor.lan_ip || neighbor.ip
  const showMgmtSeparate = primaryIp !== neighbor.ip
  const content = (
    <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">{neighbor.name}</span>
        <span className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
          {neighbor.type === 'load_balancer' ? 'Balanceador' : 'Router'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-foreground">{primaryIp}</span>
        <RouterStatusBadge status={status} size="sm" />
      </div>
      {(showMgmtSeparate || neighbor.access_type || neighbor.link_info?.lan_name) && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] text-muted-foreground">
          {neighbor.link_info?.lan_name && (
            <span className="rounded border border-violet-400/30 bg-violet-500/10 px-1.5 py-0.5 text-violet-300">
              {neighbor.link_info.lan_name}
            </span>
          )}
          {showMgmtSeparate && <span className="font-mono">Gestión: {neighbor.ip}</span>}
          <AccessTypeBadge type={neighbor.access_type} />
        </div>
      )}
    </div>
  )
  return to ? <Link to={to} className="block transition-opacity hover:opacity-80">{content}</Link> : content
}

function Column({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Icon className="h-4 w-4" /> {title}
      </h3>
      {children}
    </div>
  )
}

/** Topología física y lógica del router: salidas a Internet, el equipo y las redes de clientes. */
export function TopologyTab({ routerId: id, router, interfaceRates, pollingPaused, isAdmin }: TopologyTabProps) {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery<RouterTopology>({
    queryKey: ['router-topology', id],
    queryFn: async () => (await api.get(`/routers/${id}/topology`)).data,
    refetchInterval: pollingPaused ? false : 20_000,
    retry: false,
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin text-brand-400" /> Leyendo la topología desde el router…
      </div>
    )
  }
  if (isError || !data) {
    const detail = (error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail
    return (
      <div className="glass-card p-8 text-center text-muted-foreground">
        <Network className="mx-auto mb-2 h-10 w-10 text-muted-foreground/60" />
        <p>{detail ?? 'No se pudo leer la topología del router.'}</p>
        <button type="button" onClick={() => refetch()} className="btn-secondary mx-auto mt-4 text-xs">Reintentar</button>
      </div>
    )
  }

  const portByName = new Map(data.ports.map((p) => [p.name, p]))
  const freePorts = data.ports.filter((p) => p.role === 'free')
  const online = router.status === 'online'
  const standalonePppoe = data.pppoe_servers.filter((s) => !data.bridges.some((b) => b.name === s.interface))
  const clientBridges = data.bridges.filter((b) => !b.is_uplink && (b.dhcp_server || b.pppoe_server || b.addresses.length > 0))

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {data.uplinks.length} salida{data.uplinks.length === 1 ? '' : 's'} a Internet · {clientBridges.length + standalonePppoe.length} red
          {clientBridges.length + standalonePppoe.length === 1 ? '' : 'es'} de clientes · {freePorts.length} puerto{freePorts.length === 1 ? '' : 's'} libre{freePorts.length === 1 ? '' : 's'}
        </p>
        <button type="button" onClick={() => refetch()} disabled={isFetching} className="btn-secondary px-3 py-1.5 text-xs">
          {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Actualizar
        </button>
      </div>

      <TopologyAlerts alerts={data.alerts} />

      <div className="glass-card space-y-3 p-5">
        <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Split className="h-4 w-4" /> Conectado a
        </h3>
        <div className="grid gap-3 md:grid-cols-2 md:items-start">
          {data.upstream
            ? <NeighborCard neighbor={data.upstream} to={data.upstream.type === 'router' ? `/routers/${data.upstream.id}` : `/load-balancers/${data.upstream.id}`} />
            : <p className="rounded-lg border border-dashed border-border/50 p-3 text-xs text-muted-foreground">Aún no se indicó de qué equipo cuelga este router.</p>}
          {isAdmin
            ? <UplinkEditor key={data.upstream ? `${data.upstream.type}:${data.upstream.id}` : 'none'} routerId={id ?? ''} current={data.upstream} />
            : <p className="text-xs text-muted-foreground">Solo un administrador puede cambiar esta conexión.</p>}
        </div>
      </div>

      <div className="glass-card grid gap-6 p-5 lg:grid-cols-[1fr_auto_minmax(200px,260px)_auto_1fr] lg:items-center">
        <Column icon={Globe} title="Salida a Internet">
          {data.uplinks.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/50 p-3 text-xs text-muted-foreground">
              No se detectó una ruta por defecto ni un cliente DHCP.
            </p>
          ) : data.uplinks.map((uplink) => {
            const port = portByName.get(uplink.state_port ?? uplink.interface)
            return (
              <div key={uplink.interface} className="space-y-2 rounded-lg border border-border/50 bg-secondary/20 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-foreground">{uplink.interface}</span>
                  <span className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
                    {UPLINK_VIA_LABEL[uplink.via]}
                  </span>
                </div>
                {port && <PortChip port={port} rates={interfaceRates} />}
                <div className="text-[11px] text-muted-foreground">
                  {uplink.addresses[0] && <div>IP: <span className="font-mono">{uplink.addresses[0]}</span></div>}
                  {uplink.gateway && <div>Gateway: <span className="font-mono">{uplink.gateway}</span></div>}
                </div>
              </div>
            )
          })}
        </Column>

        <ArrowRight className="hidden h-5 w-5 self-center text-muted-foreground lg:block" />

        <div className="self-center rounded-xl border-2 border-brand-400/40 bg-brand-500/10 p-4 text-center">
          <RouterIcon className="mx-auto mb-1 h-7 w-7 text-brand-300" />
          <div className="text-sm font-semibold text-foreground">{router.name}</div>
          {(data.management?.effective_lan_ip ?? router.effective_lan_ip) ? (
            <>
              <div className="font-mono text-xs text-foreground">
                LAN: {data.management?.effective_lan_ip ?? router.effective_lan_ip}
              </div>
              <div className="mt-0.5 flex items-center justify-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="font-mono">{router.ip}</span>
                <AccessTypeBadge type={data.management?.access_type ?? router.effective_access_type} />
              </div>
            </>
          ) : (
            <div className="mt-0.5 flex items-center justify-center gap-1.5">
              <span className="font-mono text-xs text-muted-foreground">{router.ip}</span>
              <AccessTypeBadge type={data.management?.access_type ?? router.effective_access_type} />
            </div>
          )}
          <div className={`mt-1 text-[11px] font-semibold ${online ? 'text-emerald-400' : 'text-red-400'}`}>
            {online
              ? 'En línea'
              : router.status === 'no_internet'
                ? 'Sin Internet'
                : router.status === 'offline' || router.status === 'tunnel_down'
                  ? 'Fuera de línea'
                  : 'Desconocido'}
          </div>
          {router.ros_version && <div className="text-[11px] text-muted-foreground">RouterOS {router.ros_version}</div>}
          {router.uptime && <div className="text-[11px] text-muted-foreground">Activo: {router.uptime}</div>}
          <div className="mt-2 border-t border-brand-400/20 pt-2 text-[11px] text-muted-foreground">
            {data.clients.static} estáticos · {data.clients.pppoe} PPPoE
          </div>
        </div>

        <ArrowRight className="hidden h-5 w-5 self-center text-muted-foreground lg:block" />

        <Column icon={Users} title="Redes de clientes">
          {clientBridges.length === 0 && standalonePppoe.length === 0 && (
            <p className="rounded-lg border border-dashed border-border/50 p-3 text-xs text-muted-foreground">
              No hay bridges con DHCP, IP o servidor PPPoE.
            </p>
          )}
          {clientBridges.map((bridge) => (
            <div key={bridge.name} className="space-y-2 rounded-lg border border-border/50 bg-secondary/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-foreground">{bridge.name}</span>
                <span className="flex gap-1">
                  {bridge.dhcp_server && <span className="rounded-full border border-violet-400/40 px-2 py-0.5 text-[10px] uppercase text-violet-300">DHCP</span>}
                  {bridge.pppoe_server && <span className="rounded-full border border-amber-400/40 px-2 py-0.5 text-[10px] uppercase text-amber-300">PPPoE</span>}
                </span>
              </div>
              {bridge.addresses[0] && <div className="font-mono text-[11px] text-muted-foreground">{bridge.addresses.join(', ')}</div>}
              <div className="grid grid-cols-2 gap-2">
                {bridge.ports.map((name) => {
                  const port = portByName.get(name)
                  return port ? <PortChip key={name} port={port} rates={interfaceRates} /> : (
                    <div key={name} className="rounded-lg border border-border/50 px-3 py-2 font-mono text-xs text-muted-foreground">{name}</div>
                  )
                })}
              </div>
            </div>
          ))}
          {standalonePppoe.map((server) => (
            <div key={server.interface} className="rounded-lg border border-amber-400/30 bg-amber-500/5 p-3 text-xs">
              <span className="font-mono font-semibold text-foreground">{server.interface}</span>
              <span className="ml-2 text-amber-300">Servidor PPPoE{server.service_name ? ` · ${server.service_name}` : ''}</span>
            </div>
          ))}
          {data.vlans.length > 0 && (
            <div className="text-[11px] text-muted-foreground">
              VLAN: {data.vlans.map((v) => `${v.name}${v.vlan_id ? ` (${v.vlan_id})` : ''}`).join(', ')}
            </div>
          )}
        </Column>
      </div>

      {(data.tunnels?.length ?? 0) > 0 && (
        <div className="glass-card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Shield className="h-4 w-4 text-amber-400" /> Túneles y Gestión VPN ({data.tunnels!.length})
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {data.tunnels!.map((tunnel) => {
              const dot = tunnel.disabled ? 'bg-slate-500' : tunnel.running ? 'bg-emerald-400' : 'bg-red-400'
              return (
                <div key={tunnel.name} className="rounded-lg border border-amber-400/30 bg-amber-500/5 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-mono font-semibold text-foreground">
                      <span className={`h-2 w-2 rounded-full ${dot}`} />
                      {tunnel.name}
                    </span>
                    <div className="flex items-center gap-1">
                      <AccessTypeBadge type={tunnel.tunnel_kind ?? 'vpn'} />
                      {tunnel.is_management && (
                        <span className="rounded-full border border-brand-400/40 bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-brand-300">
                          Gestión API
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {tunnel.addresses.length > 0 ? tunnel.addresses.join(', ') : (tunnel.type ?? 'Túnel')}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <DetectedDevices routerId={id ?? ''} devices={data.neighbors} inferredUpstream={data.inferred_upstream} isAdmin={isAdmin} />

      {data.downstream.length > 0 && (
        <div className="glass-card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Split className="h-4 w-4 rotate-180" /> Routers conectados a este equipo ({data.downstream.length})
          </h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {data.downstream.map((neighbor) => <NeighborCard key={neighbor.id} neighbor={neighbor} to={`/routers/${neighbor.id}`} />)}
          </div>
        </div>
      )}

      <div className="glass-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">Puertos del equipo</h3>
          <div className="flex flex-wrap gap-2 text-[10px] uppercase">
            {(['wan', 'clients', 'pppoe', 'transit', 'bridge', 'free'] as const).map((role) => (
              <span key={role} className={`rounded-full border px-2 py-0.5 ${ROLE_CLASS[role]}`}>{ROLE_LABEL[role]}</span>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
          {data.ports.map((port) => <PortChip key={port.name} port={port} rates={interfaceRates} />)}
        </div>
      </div>
    </div>
  )
}
