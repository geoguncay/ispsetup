/**
 * Cortes recientes y en curso.
 */
import { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, ExternalLink, Clock, ChevronLeft, ChevronRight } from 'lucide-react'
import { formatDuration, NetworkHealthReport } from '@/pages/reports/shared'
interface NhrOutagesSectionProps {
  data: NetworkHealthReport
  isPlaceholderData: boolean
  outagesPage: number
  outagesPageSize: number
  outagesRangeEnd: number
  outagesRangeStart: number
  outagesTotalPages: number
  setOutagesPage: Dispatch<SetStateAction<number>>
  setOutagesPageSize: Dispatch<SetStateAction<number>>
  totalOutages: number
}

export function NhrOutagesSection({ data, isPlaceholderData, outagesPage, outagesPageSize, outagesRangeEnd, outagesRangeStart, outagesTotalPages, setOutagesPage, setOutagesPageSize, totalOutages }: NhrOutagesSectionProps) {
  return (
    <>
          {/* Cortes recientes y en curso */}
          <div className="glass-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Clock className="w-4 h-4 text-red-400" /> Cortes en curso y recientes
              </h3>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {isPlaceholderData && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />}
                <span>
                  {totalOutages <= 10
                    ? `${totalOutages} ${totalOutages === 1 ? 'evento' : 'eventos'}`
                    : `Mostrando ${outagesRangeStart}–${outagesRangeEnd} de ${totalOutages}`}
                </span>
              </div>
            </div>
            <div className={`overflow-x-auto transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Cliente</th>
                    <th className="px-4 py-2">Router</th>
                    <th className="px-4 py-2">Inicio</th>
                    <th className="px-4 py-2">Fin</th>
                    <th className="px-4 py-2 text-right">Duración</th>
                    <th className="px-4 py-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_outages.map((o) => (
                    <tr key={o.outage_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                      <td className="px-4 py-2">
                        <Link
                          to={`/clients/${o.client_id}`}
                          className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                        >
                          <span>{o.client_name}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground text-xs">{o.router_name ?? '—'}</td>
                      <td className="px-4 py-2 font-mono text-xs">
                        {new Date(o.started_at).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-muted-foreground">
                        {o.ended_at
                          ? new Date(o.ended_at).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs font-semibold">
                        {formatDuration(o.duration_seconds)}
                      </td>
                      <td className="px-4 py-2">
                        {o.ongoing ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-400 border border-red-500/30">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse" />
                            En curso
                          </span>
                        ) : o.end_reason === 'suspended' ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400">
                            Suspendido
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
                            Restablecido
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {data.recent_outages.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                        Sin cortes registrados en el período seleccionado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {totalOutages > 10 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-border/50 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span>Por página:</span>
                  <select
                    value={outagesPageSize}
                    onChange={(e) => { setOutagesPageSize(Number(e.target.value)); setOutagesPage(1) }}
                    className="input-field !py-1 text-xs"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>

                {outagesTotalPages > 1 && (
                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <button
                      type="button"
                      disabled={outagesPage <= 1}
                      onClick={() => setOutagesPage((p) => Math.max(1, p - 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <span className="font-mono text-muted-foreground px-1">
                      Página {outagesPage} de {outagesTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={outagesPage >= outagesTotalPages}
                      onClick={() => setOutagesPage((p) => Math.min(outagesTotalPages, p + 1))}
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
