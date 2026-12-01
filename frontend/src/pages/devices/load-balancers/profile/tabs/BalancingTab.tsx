import { Network } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { PortStatusBadge } from '../PortStatusBadge'
import type { LbInterface, NetworkConfig, WanLink } from '../types'
import { wanRoleLabels } from '../wanRoles'

interface BalancingTabProps {
  algorithm: 'pcc' | 'failover'
  wanLinks: WanLink[]
  config: NetworkConfig | null
  interfaces: LbInterface[]
  pendingApply: boolean
}

/** Balanceo configurado (solo lectura): los cambios se hacen desde el asistente "Balancear". */
export function BalancingTab({ algorithm, wanLinks, config, interfaces, pendingApply }: BalancingTabProps) {
  const roleLabels = wanRoleLabels(algorithm, wanLinks)

  return (
        <div className="space-y-5">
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
        </div>
  )
}
