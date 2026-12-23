/**
 * Salud y recursos por router.
 */
import { Link } from 'react-router-dom'
import { ExternalLink, Cpu } from 'lucide-react'
import { NetworkHealthReport } from '@/pages/reports/shared'
interface NhrRoutersSectionProps {
  data: NetworkHealthReport
}

import { uptimeAccent } from '../../networkHealthStyles'

export function NhrRoutersSection({ data }: NhrRoutersSectionProps) {
  return (
    <>
          {/* Salud y recursos por router */}
          <div className="glass-card overflow-hidden">
            <div className="flex items-center justify-between p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Cpu className="w-4 h-4 text-brand-400" /> Salud y recursos por router
              </h3>
              <span className="text-xs text-muted-foreground">{data.by_router.length} routers</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Router</th>
                    <th className="px-4 py-2 hidden md:table-cell">Sitio</th>
                    <th className="px-4 py-2 text-right">On / Act</th>
                    <th className="px-4 py-2 text-right">Uptime API</th>
                    <th className="px-4 py-2 text-right">Disp. Clientes</th>
                    <th className="px-4 py-2 text-right">Cortes</th>
                    <th className="px-4 py-2 text-right hidden sm:table-cell">Latencia</th>
                    <th className="px-4 py-2 text-right hidden lg:table-cell">CPU (Prom/Máx)</th>
                    <th className="px-4 py-2 text-right hidden lg:table-cell">RAM</th>
                    <th className="px-4 py-2 text-right hidden xl:table-cell">Temp máx</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_router.map((r) => (
                    <tr key={r.router_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                      <td className="px-4 py-2">
                        <Link
                          to={`/routers/${r.router_id}`}
                          className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                        >
                          <span>{r.router_name}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground text-xs hidden md:table-cell">{r.site_name ?? '—'}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs">
                        <span className="text-emerald-400">{r.online_clients}</span>
                        <span className="text-muted-foreground"> / {r.active_clients}</span>
                      </td>
                      <td className={`px-4 py-2 text-right font-mono font-semibold text-xs ${uptimeAccent(r.router_uptime_pct)}`}>
                        {r.router_uptime_pct !== null ? `${r.router_uptime_pct.toFixed(2)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono font-semibold text-xs ${uptimeAccent(r.client_availability_pct)}`}>
                        {r.client_availability_pct !== null ? `${r.client_availability_pct.toFixed(2)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs ${r.outages_count > 0 ? 'text-red-400 font-semibold' : 'text-muted-foreground'}`}>
                        {r.outages_count}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden sm:table-cell">
                        {r.avg_latency_ms !== null ? `${r.avg_latency_ms.toFixed(1)} ms` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs hidden lg:table-cell ${r.max_cpu_pct !== null && r.max_cpu_pct >= 85 ? 'text-red-400 font-semibold' : 'text-muted-foreground'
                        }`}>
                        {r.avg_cpu_pct !== null ? `${r.avg_cpu_pct.toFixed(0)}% / ${r.max_cpu_pct ?? '—'}%` : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden lg:table-cell">
                        {r.avg_mem_pct !== null ? `${r.avg_mem_pct.toFixed(0)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs hidden xl:table-cell ${r.max_temp_c !== null && r.max_temp_c >= 65 ? 'text-amber-400 font-semibold' : 'text-muted-foreground'
                        }`}>
                        {r.max_temp_c !== null ? `${r.max_temp_c.toFixed(0)}°C` : '—'}
                      </td>
                    </tr>
                  ))}
                  {data.by_router.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-4 py-6 text-center text-xs text-muted-foreground">
                        Sin routers activos para los filtros seleccionados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
    </>
  )
}
