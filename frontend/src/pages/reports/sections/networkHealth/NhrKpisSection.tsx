/**
 * Indicadores clave de salud de red.
 */
import { HeartPulse, Server, Wifi, WifiOff, Activity, ShieldAlert } from 'lucide-react'
import { KpiCard, formatDuration, NetworkHealthReport } from '@/pages/reports/shared'
interface NhrKpisSectionProps {
  data: NetworkHealthReport
}

import { uptimeAccent, scoreAccent } from '../../networkHealthStyles'

export function NhrKpisSection({ data }: NhrKpisSectionProps) {
  return (
    <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <KpiCard
              label="Disp. clientes"
              value={data.client_availability_pct !== null ? `${data.client_availability_pct.toFixed(2)}%` : '—'}
              icon={Wifi}
              accent={uptimeAccent(data.client_availability_pct)}
              sublabel={`${data.online_clients} online · ${data.offline_clients} offline`}
            />
            <KpiCard
              label="Uptime routers"
              value={data.router_uptime_pct !== null ? `${data.router_uptime_pct.toFixed(2)}%` : '—'}
              icon={Server}
              accent={uptimeAccent(data.router_uptime_pct)}
              sublabel={data.avg_poll_ms !== null
                ? `${data.routers_monitored} routers · ${data.avg_poll_ms} ms API`
                : `${data.routers_monitored} routers activos`}
            />
            <KpiCard
              label="Cortes"
              value={data.total_outages.toLocaleString('es-EC')}
              icon={WifiOff}
              accent={data.ongoing_outages > 0 ? 'text-red-400' : 'text-foreground'}
              sublabel={`${data.ongoing_outages} en curso · prom. ${data.total_outages ? formatDuration(data.avg_outage_seconds) : '—'}`}
            />
            <KpiCard
              label="Latencia / Pérdida"
              value={data.avg_latency_ms !== null ? `${data.avg_latency_ms.toFixed(1)} ms` : '—'}
              icon={Activity}
              accent={data.avg_latency_ms !== null && data.avg_latency_ms > 80 ? 'text-amber-400' : 'text-cyan-400'}
              sublabel={`Pérdida: ${data.avg_packet_loss_pct !== null ? `${data.avg_packet_loss_pct.toFixed(2)}%` : '—'} · Jitter: ${data.avg_jitter_ms !== null ? `${data.avg_jitter_ms}ms` : '—'}`}
            />
            <KpiCard
              label="Salud promedio"
              value={data.avg_health_score !== null ? `${data.avg_health_score.toFixed(1)} / 100` : '—'}
              icon={HeartPulse}
              accent={scoreAccent(data.avg_health_score)}
              sublabel={`${data.total_active_clients} clientes activos`}
            />
            <KpiCard
              label="Incidencias"
              value={String(data.offline_clients + data.mac_mismatch_clients)}
              icon={ShieldAlert}
              accent={data.offline_clients + data.mac_mismatch_clients > 0 ? 'text-amber-400' : 'text-emerald-400'}
              sublabel={`${data.offline_clients} offline · ${data.mac_mismatch_clients} MAC distinta`}
            />
          </div>
    </>
  )
}
