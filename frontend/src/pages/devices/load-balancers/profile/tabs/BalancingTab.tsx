import { Network } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { PortStatusBadge } from '../PortStatusBadge'
import { wanRoleLabels } from '../wanRoles'
import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Router, ChevronDown, ChevronRight, RefreshCw, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { lanInterface, WanLink, type LanConfig, type LanDetails, type LanLink, type LbInterface, type NetworkConfig } from '../types'


interface BalancingTabProps {
  id?: string
  algorithm: 'pcc' | 'failover'
  wanLinks: WanLink[]
  lanLinks: LanLink[]
  config: NetworkConfig | null
  interfaces: LbInterface[]
  pollingPaused: boolean
  pendingApply: boolean
}



export function BalancingTab({ id, algorithm, wanLinks,lanLinks, config, interfaces, pollingPaused, pendingApply }: BalancingTabProps) {
  const roleLabels = wanRoleLabels(algorithm, wanLinks)
  const [expanded, setExpanded] = useState<string | null>(null)

  // Consulta en vivo al equipo (DHCP, clientes): solo cuando hay LAN y alguna está expandida.
  const { data: details = [], isFetching, isError, refetch } = useQuery<LanDetails[]>({
    queryKey: ['load-balancer-lan-details', id],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}/lan-details`)
      return data
    },
    enabled: Boolean(id) && lanLinks.length > 0 && expanded !== null,
    refetchInterval: expanded && !pollingPaused ? 15_000 : false,
  })

  return (
    <div className="space-y-5">
      {/* Tabla de enlaces WAN */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-border/40 pb-2">
          <div className="flex items-center gap-2 text-brand-400 font-semibold text-sm">
            <Network className="w-4.5 h-4.5" />
            <span>Enlaces WAN</span>
          </div>
        </div>

        {config && (
          <p className="text-xs text-muted-foreground">
            <> Algoritmo: <span className="font-mono text-foreground"> {algorithm === 'pcc' ? 'PCC' : 'Failover'} </span></>
            {algorithm === 'pcc' && <> · Clasificador <span className="font-mono text-foreground">{config.classifier}</span> · </>}
            Comprobación de failover cada <span className="text-foreground">{config.failover_interval} s</span>
            {config.routes.length > 0 && (
              <> · Rutas a otro MikroTik: <span className="font-mono text-foreground">{config.routes.map((r) => `${r.destination} → ${r.gateway}`).join(', ')}</span></>
            )}
          </p>
          
        )}

        {wanLinks.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm">
            <Network className="w-8 h-8 mx-auto mb-2 text-muted-foreground/50" />
            No hay enlaces WAN configurados. Se configuran con el botón Balancear.
          </div>
        ) : (
          <div className="overflow-x-auto -mx-5">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Interfaz</th>
                  <th>Estado</th>
                  <th>IP</th>
                  <th>Gateway</th>
                  <th>Tráfico</th>
                  <th>{algorithm === 'pcc' ? 'Peso / Participación' : 'Prioridad / Rol'}</th>
                </tr>
              </thead>
              <tbody>
                {wanLinks.map((link, index) => {
                    const iface = interfaces.find((i) => i.name === link.interface)
                    return (
                      <tr key={index}>
                        <td className="text-sm text-foreground">{link.name || <span className="text-muted-foreground">—</span>}</td>
                        <td className="font-mono text-sm font-semibold text-foreground">{link.interface}</td>
                        <td>
                          {iface ? (
                            <PortStatusBadge running={iface.running} disabled={iface.disabled} />
                          ) : (
                            <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/20">
                              Sin detectar
                            </span>
                          )}
                        </td>
                        <td className="font-mono text-xs text-muted-foreground">{iface?.address ?? '—'}</td>
                        <td className="font-mono text-xs text-muted-foreground">
                          {link.mode === 'dhcp' ? (iface?.gateway ?? '—') : link.gateway}
                        </td>
                        <td className="font-mono text-xs">
                          {iface && iface.running ? (
                            <>
                              <span className="text-cyan-400 font-semibold">↓ {formatSpeed(iface.rx_rate)}</span>
                              {' '}
                              <span className="text-violet-400 font-semibold">↑ {formatSpeed(iface.tx_rate)}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td>
                          <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-400 border border-brand-500/20 whitespace-nowrap">
                            {roleLabels[index]}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        )}
        {pendingApply && (
          <p className="text-xs text-amber-400 pt-2 border-t border-border/30">
            Hay cambios guardados que todavía no se aplicaron en el equipo.
          </p>
        )}
      </div>

      {/* Tabla de enlaces LAN */}
      <div className="glass-card p-5 space-y-4">
        <div className="glass-card p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-border/40 pb-2">
            <div className="flex items-center gap-2 text-brand-400 font-semibold text-sm">
              <Router className="w-4.5 h-4.5" />
              <span>Redes LAN</span>
            </div>
          </div>
  
          {config && (
            <p className="text-xs text-muted-foreground">
              DNS del router: <span className="font-mono text-foreground">{config.dns_servers.join(', ')}</span>
            </p>
          )}
  
          {lanLinks.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">
              <Router className="w-8 h-8 mx-auto mb-2 text-muted-foreground/50" />
              No hay LAN definidas. Se configuran con el botón Balancear.
            </div>
          ) : (
            <div className="overflow-x-auto -mx-5">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="w-8"></th>
                    <th>Nombre</th>
                    <th>Interfaz</th>
                    <th>Estado</th>
                    <th>IP</th>
                    <th>Tráfico</th>
                  </tr>
                </thead>
                <tbody>
                  {lanLinks.map((lan) => {
                    const iface = interfaces.find((i) => i.name === lan.interface)
                    const isOpen = expanded === lan.interface
                    const detail = details.find((d) => d.interface === lan.interface)
                    const saved = config?.lans.find((l) => lanInterface(l) === lan.interface)
                    return (
                      <Fragment key={lan.interface}>
                        <tr>
                          <td>
                            <button
                              type="button"
                              onClick={() => setExpanded(isOpen ? null : lan.interface)}
                              className="text-muted-foreground hover:text-foreground"
                              title={isOpen ? 'Ocultar detalle' : 'Ver DHCP y clientes'}
                            >
                              {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </button>
                          </td>
                          <td className="text-sm text-foreground">{lan.name || <span className="text-muted-foreground">—</span>}</td>
                          <td className="font-mono text-sm font-semibold text-foreground">{lan.interface}</td>
                          <td>
                            {iface ? (
                              <PortStatusBadge running={iface.running} disabled={iface.disabled} />
                            ) : (
                              <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/20">
                                Sin detectar
                              </span>
                            )}
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">{iface?.address ?? '—'}</td>
                          <td className="font-mono text-xs">
                            {iface && iface.running ? (
                              <>
                                <span className="text-cyan-400 font-semibold">↓ {formatSpeed(iface.rx_rate)}</span>
                                {' '}
                                <span className="text-violet-400 font-semibold">↑ {formatSpeed(iface.tx_rate)}</span>
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                        {saved && (
                          <tr>
                            <td />
                            <td colSpan={5} className="!pt-0">
                              <LanSummary lan={saved} />
                            </td>
                          </tr>
                        )}
                        {isOpen && (
                          <tr>
                            <td colSpan={6} className="bg-black/10">
                              <LanDetailPanel detail={detail} isLoading={isFetching && !detail} isError={isError} onRefresh={() => refetch()} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function limitText(label: string, down: number | null, up: number | null): string | null {
  if (!down && !up) return null
  return `${label} ↓ ${down ? `${down} Mbps` : 'sin límite'} · ↑ ${up ? `${up} Mbps` : 'sin límite'}`
}

function LanSummary({ lan }: { lan: LanConfig }) {
  const items: Array<[string, string]> = [
    ['Puertos', lan.interfaces.join(', ')],
    ['IP', lan.address],
    ['DHCP', lan.dhcp ? `${lan.dhcp.range_start} – ${lan.dhcp.range_end} (${lan.dhcp.lease_hours} h)` : 'No se crea'],
    ['DNS de clientes', lan.client_dns.length ? lan.client_dns.join(', ') : 'El router'],
  ]
  const tags = [
    lan.vlan_id ? `VLAN ${lan.vlan_id}` : null,
    lan.isolated ? 'Aislada' : null,
    limitText('Total', lan.download_limit_mbps, lan.upload_limit_mbps),
    limitText('Por cliente', lan.client_download_limit_mbps, lan.client_upload_limit_mbps),
  ].filter((tag): tag is string => !!tag)

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {items.map(([label, value]) => (
        <span key={label}>
          <span className="text-muted-foreground">{label}: </span>
          <span className="font-mono text-foreground">{value}</span>
        </span>
      ))}
      {tags.map((tag) => (
        <span key={tag} className="rounded-full border border-brand-500/20 bg-brand-500/10 px-2 py-0.5 text-[10px] font-semibold text-brand-400">
          {tag}
        </span>
      ))}
    </div>
  )
}

function LanDetailPanel({
  detail, isLoading, isError, onRefresh,
}: { detail: LanDetails | undefined; isLoading: boolean; isError: boolean; onRefresh: () => void }) {
  if (isLoading) {
    return (
      <div className="p-4 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" /> Consultando el equipo...
      </div>
    )
  }
  if (isError || !detail) {
    return (
      <div className="p-4 flex items-center justify-between text-xs text-destructive">
        <span>No se pudo consultar el detalle de esta LAN en el equipo.</span>
        <button type="button" onClick={onRefresh} className="btn-secondary py-1 px-2.5 text-xs">Reintentar</button>
      </div>
    )
  }

  const { dhcp, top_clients: topClients, addresses } = detail
  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          IP del equipo en esta LAN: <span className="font-mono text-foreground">{addresses.length ? addresses.join(', ') : '—'}</span>
        </p>
        <button type="button" onClick={onRefresh} className="btn-secondary py-1 px-2.5 text-xs">
          <RefreshCw className="w-3.5 h-3.5" />
          Actualizar
        </button>
      </div>

      {dhcp ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-foreground">
            Servidor DHCP <span className="font-mono text-muted-foreground">{dhcp.server}</span>
            {dhcp.pool_size > 0 && (
              <span className="text-muted-foreground font-normal"> · {dhcp.in_use} de {dhcp.pool_size} IPs en uso ({dhcp.pool_ranges})</span>
            )}
          </p>
          {dhcp.clients.length === 0 ? (
            <p className="text-xs text-muted-foreground">Sin clientes registrados.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr><th>IP</th><th>MAC</th><th>Hostname</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {dhcp.clients.map((client, i) => (
                  <tr key={`${client.mac}-${i}`}>
                    <td className="font-mono text-xs">{client.address ?? '—'}</td>
                    <td className="font-mono text-xs text-muted-foreground">{client.mac ?? '—'}</td>
                    <td className="text-xs text-foreground">{client.hostname ?? '—'}</td>
                    <td className="text-xs text-muted-foreground">{client.status ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Esta LAN no tiene un servidor DHCP en este equipo.</p>
      )}

      {topClients.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-foreground">Clientes que más consumen ahora</p>
          <table className="data-table">
            <thead>
              <tr><th>IP</th><th>Velocidad</th><th>Conexiones</th></tr>
            </thead>
            <tbody>
              {topClients.map((client) => (
                <tr key={client.address}>
                  <td className="font-mono text-xs">{client.address}</td>
                  <td className="font-mono text-xs text-cyan-400 font-semibold">{formatSpeed(client.rate_bps)}</td>
                  <td className="text-xs text-muted-foreground">{client.connections}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
