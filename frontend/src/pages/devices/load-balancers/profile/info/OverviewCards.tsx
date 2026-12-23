import { Activity, Cog, Network, Router as RouterIcon } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import { OverviewCard as Card, OverviewLine as Line, availabilityColor } from '@/pages/devices/shared/OverviewCard'
import { hasPendingChanges } from '../pendingChanges'
import type { LbInterface, LbProfileTab, LoadBalancer } from '../types'
import { useLbOverview } from './useLbOverview'

interface OverviewCardsProps {
  lb: LoadBalancer
  interfaces: LbInterface[]
  pollingPaused: boolean
  onSelectTab: (tab: LbProfileTab) => void
}

/** Cuatro vistazos del balanceador: conexión, enlaces WAN, routers conectados y configuración. */
export function OverviewCards({ lb, interfaces, pollingPaused, onSelectTab }: OverviewCardsProps) {
  const { data } = useLbOverview(lb.id, pollingPaused)
  const availability = data?.availability

  const wanLinks = lb.wan_links ?? []
  const wanStates = wanLinks.map((link) => interfaces.find((iface) => iface.name === link.interface))
  const wanUp = wanStates.filter((iface) => iface?.running && !iface.disabled).length
  const wanDown = wanStates.reduce((sum, iface) => sum + (iface?.running ? iface.rx_rate : 0), 0)
  const wanUpload = wanStates.reduce((sum, iface) => sum + (iface?.running ? iface.tx_rate : 0), 0)

  const routers = data?.routers ?? []
  const routersDown = routers.filter((router) => router.status && router.status !== 'online').length

  const pending = hasPendingChanges(lb)
  const scriptOk = lb.last_script_status === 'success'

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Card title="Conexión · 7 días" icon={<Activity className="h-3.5 w-3.5" />} onClick={() => onSelectTab('estadisticas')}>
        <p className={`font-mono text-lg font-semibold ${availabilityColor(availability?.availability_pct)}`}>
          {availability?.availability_pct == null ? '—' : `${availability.availability_pct}%`}
        </p>
        <Line label="Caídas" value={availability ? availability.outages : '—'} />
        <Line label="Tiempo caído" value={availability ? formatDuration(availability.down_seconds) : '—'} />
      </Card>

      <Card title="Enlaces WAN" icon={<Network className="h-3.5 w-3.5" />} onClick={() => onSelectTab('balanceo')}>
        <p className={`font-mono text-lg font-semibold ${wanLinks.length === 0 ? 'text-muted-foreground' : wanUp === wanLinks.length ? 'text-emerald-400' : wanUp === 0 ? 'text-red-400' : 'text-amber-400'}`}>
          {wanLinks.length === 0 ? '—' : `${wanUp} de ${wanLinks.length}`}
          {wanLinks.length > 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">con enlace</span>}
        </p>
        <Line label="Algoritmo" value={lb.algorithm === 'failover' ? 'Failover' : 'PCC'} />
        <Line label="Tráfico ahora" value={wanLinks.length ? `↓ ${formatSpeed(wanDown)} · ↑ ${formatSpeed(wanUpload)}` : '—'} />
      </Card>

      <Card title="Routers conectados" icon={<RouterIcon className="h-3.5 w-3.5" />} onClick={() => onSelectTab('topologia')}>
        <p className="font-mono text-lg font-semibold text-foreground">{data ? routers.length : '—'}</p>
        <Line label="Clientes detrás" value={data ? data.clients_total : '—'} />
        <Line label="Fuera de línea" value={data ? <span className={routersDown ? 'text-red-400' : ''}>{routersDown}</span> : '—'} />
      </Card>

      <Card title="Configuración" icon={<Cog className="h-3.5 w-3.5" />} onClick={() => onSelectTab('balanceo')}>
        <p className={`font-mono text-lg font-semibold ${pending ? 'text-amber-400' : lb.last_script_status ? (scriptOk ? 'text-emerald-400' : 'text-red-400') : 'text-muted-foreground'}`}>
          {pending ? 'Sin aplicar' : lb.last_script_status ? (scriptOk ? 'Aplicada' : 'Con error') : 'Sin configurar'}
        </p>
        <Line label="Último script" value={lb.last_script_applied_at ? new Date(lb.last_script_applied_at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'} />
        <Line label="Redes LAN" value={(lb.network_config?.lans.length ?? lb.lan_links?.length) ?? 0} />
      </Card>
    </div>
  )
}
