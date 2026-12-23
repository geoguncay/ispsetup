/**
 * Clientes con mayor afectación, con paginación.
 */
import { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, AlertTriangle, ExternalLink, ChevronLeft, ChevronRight } from 'lucide-react'
import { formatDuration, NetworkHealthReport } from '@/pages/reports/shared'
interface NhrAffectedSectionProps {
  affectedPage: number
  affectedPageSize: number
  data: NetworkHealthReport
  isPlaceholderData: boolean
  rangeEnd: number
  rangeStart: number
  setAffectedPage: Dispatch<SetStateAction<number>>
  setAffectedPageSize: Dispatch<SetStateAction<number>>
  totalAffected: number
  totalPages: number
}

import { LEVEL_STYLES, uptimeAccent } from '../../networkHealthStyles'

export function NhrAffectedSection({ affectedPage, affectedPageSize, data, isPlaceholderData, rangeEnd, rangeStart, setAffectedPage, setAffectedPageSize, totalAffected, totalPages }: NhrAffectedSectionProps) {
  return (
    <>
          {/* Clientes con mayor afectación */}
          <div className="glass-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" /> Clientes con mayor afectación y alertas
              </h3>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {isPlaceholderData && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />}
                <span>
                  {totalAffected <= 10
                    ? `${totalAffected} ${totalAffected === 1 ? 'cliente' : 'clientes'}`
                    : `Mostrando ${rangeStart}–${rangeEnd} de ${totalAffected}`}
                </span>
              </div>
            </div>
            <div className={`overflow-x-auto transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Cliente</th>
                    <th className="px-4 py-2 hidden md:table-cell">Router / Plan</th>
                    <th className="px-4 py-2">Estado</th>
                    <th className="px-4 py-2 text-right">Salud</th>
                    <th className="px-4 py-2 text-right">Disp.</th>
                    <th className="px-4 py-2 text-right">Cortes</th>
                    <th className="px-4 py-2 text-right hidden sm:table-cell">Lat. / Pérd.</th>
                    <th className="px-4 py-2 hidden xl:table-cell">Alerta principal</th>
                  </tr>
                </thead>
                <tbody>
                  {data.affected_clients.map((c) => {
                    const st = LEVEL_STYLES[c.health_level ?? 'unknown'] ?? LEVEL_STYLES.unknown
                    return (
                      <tr key={c.client_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                        <td className="px-4 py-2">
                          <Link
                            to={`/clients/${c.client_id}`}
                            className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                          >
                            <span>{c.client_name}</span>
                            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </Link>
                        </td>
                        <td className="px-4 py-2 hidden md:table-cell">
                          <div className="text-xs text-foreground">{c.router_name ?? '—'}</div>
                          <div className="text-[11px] text-muted-foreground">{c.plan_name ?? '—'}</div>
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {c.online === true ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
                                En línea
                              </span>
                            ) : c.online === false ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-400">
                                Offline{c.offline_seconds ? ` (${formatDuration(c.offline_seconds)})` : ''}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Sin dato</span>
                            )}
                            {c.mac_mismatch && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-400">
                                MAC
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          {c.health_score !== null ? (
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-mono font-semibold border ${st.badge}`}>
                              {c.health_score.toFixed(0)}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`px-4 py-2 text-right font-mono text-xs font-semibold ${uptimeAccent(c.availability_pct)}`}>
                          {c.availability_pct !== null ? `${c.availability_pct.toFixed(2)}%` : '—'}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-xs">
                          <span className={c.outages_count > 0 ? 'text-red-400 font-semibold' : 'text-muted-foreground'}>
                            {c.outages_count}
                          </span>
                          {c.downtime_seconds > 0 && (
                            <div className="text-[10px] text-muted-foreground">{formatDuration(c.downtime_seconds)}</div>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden sm:table-cell">
                          {c.avg_latency_ms !== null ? `${c.avg_latency_ms.toFixed(0)}ms` : '—'}
                          {' / '}
                          {c.avg_packet_loss_pct !== null ? `${c.avg_packet_loss_pct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground max-w-[260px] truncate hidden xl:table-cell" title={c.top_alert ?? ''}>
                          {c.top_alert ?? '—'}
                        </td>
                      </tr>
                    )
                  })}
                  {data.affected_clients.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-xs text-muted-foreground">
                        No hay clientes que coincidan con los filtros actuales.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {totalAffected > 10 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-border/50 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span>Por página:</span>
                  <select
                    value={affectedPageSize}
                    onChange={(e) => { setAffectedPageSize(Number(e.target.value)); setAffectedPage(1) }}
                    className="input-field !py-1 text-xs"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <button
                      type="button"
                      disabled={affectedPage <= 1}
                      onClick={() => setAffectedPage((p) => Math.max(1, p - 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <span className="font-mono text-muted-foreground px-1">
                      Página {affectedPage} de {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={affectedPage >= totalPages}
                      onClick={() => setAffectedPage((p) => Math.min(totalPages, p + 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <span>Siguiente</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
    </>
  )
}
