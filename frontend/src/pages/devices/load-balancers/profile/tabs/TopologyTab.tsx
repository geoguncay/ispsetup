import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { Network, Waypoints } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { hasPendingChanges } from '../pendingChanges'
import { buildTopology, type LinkState, type PortUse, type TopologyLan } from '../topology'
import { lanInterface, type LbInterface, type LoadBalancer } from '../types'
import { useLbOverview } from '../info/useLbOverview'
import { TopologyMobile } from './TopologyMobile'
import { PORT_USE_LABEL, STATE_CLASS, STATE_LABEL } from './topologyShared'

const WAN_COLUMN = 180
const PORT_STEP = 56
const MIN_WIDTH = 760
const ROUTER_TOP = 250
const ROUTER_HEIGHT = 124
const ROUTER_BOTTOM = ROUTER_TOP + ROUTER_HEIGHT
const LAN_TOP = ROUTER_BOTTOM + 80
const NODE_HEIGHT = 166
const NODE_COLUMN = 300

const PORT_CLASS: Record<PortUse, string> = {
  wan: 'fill-brand-500/30 stroke-brand-400',
  lan: 'fill-violet-500/30 stroke-violet-400',
  free: 'fill-secondary stroke-slate-600',
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Línea entre dos nodos: continua si el enlace está activo o caído, punteada sin dato. */
function Cable({ from, to, state }: { from: [number, number]; to: [number, number]; state: LinkState }) {
  const [x1, y1] = from
  const [x2, y2] = to
  const middle = (y1 + y2) / 2
  return (
    <path
      d={`M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeDasharray={state === 'up' || state === 'down' ? undefined : '6 5'}
      className={STATE_CLASS[state]}
    />
  )
}

function Cloud({ x, y, state }: { x: number; y: number; state: LinkState }) {
  return (
    <g transform={`translate(${x - 36} ${y})`} className={STATE_CLASS[state]}>
      <path
        d="M18 46 C7 46 2 39 2 32 C2 25 7 20 14 19 C15 9 24 2 35 2 C45 2 53 8 55 17 C64 17 70 23 70 31 C70 40 63 46 55 46 Z"
        fill="currentColor"
        fillOpacity={0.15}
        stroke="currentColor"
        strokeWidth={2.5}
      />
      <path d="M28 36 V18 M22 24 L28 17 L34 24 M45 18 V36 M39 30 L45 37 L51 30" fill="none" stroke="currentColor" strokeWidth={3} />
    </g>
  )
}

function Line({ x, y, text, className = 'fill-muted-foreground', max = 28 }: {
  x: number
  y: number
  text: string
  className?: string
  max?: number
}) {
  return (
    <text x={x} y={y} textAnchor="middle" className={`text-[11px] ${className}`}>
      <title>{text}</title>
      {truncate(text, max)}
    </text>
  )
}

interface TopologyTabProps {
  lb: LoadBalancer
  interfaces: LbInterface[]
}

/** Diagrama vertical (solo lectura): Internet → router con sus puertos → red LAN. */
export function TopologyTab({ lb, interfaces }: TopologyTabProps) {
  const online = lb.status !== 'offline' && lb.status !== 'tunnel_down'
  const { ports, wans, lans } = buildTopology(lb, interfaces, online)
  const { data: overview } = useLbOverview(lb.id, false)
  const downstreamRouters = overview?.routers ?? []
  const routes = lb.network_config?.routes ?? []
  const hasLan = lans.length > 0
  // Fila inferior: una caja por LAN y, si hay rutas, la del otro MikroTik.
  const boxes = lans.length + (routes.length > 0 ? 1 : 0)

  const width = Math.max(MIN_WIDTH, wans.length * WAN_COLUMN + 40, ports.length * PORT_STEP + 80, boxes * NODE_COLUMN + 40)
  const center = width / 2
  const portX = new Map(ports.map((p, i) => [p.name, center + (i - (ports.length - 1) / 2) * PORT_STEP]))

  // Las nubes siguen el orden de los puertos para que los cables no se crucen.
  const orderedWans = [...wans].sort((a, b) => portX.get(a.link.interface)! - portX.get(b.link.interface)!)
  const wanX = (index: number) => (width / orderedWans.length) * (index + 0.5)

  const boxX = (index: number) => center + (index - (boxes - 1) / 2) * NODE_COLUMN
  const routesCenter = boxX(boxes - 1)
  const height = hasLan || routes.length > 0 ? LAN_TOP + NODE_HEIGHT : ROUTER_BOTTOM + 20

  // Si el diagrama no cabe, se abre centrado en el router y no en el borde izquierdo.
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
  }, [width])

  return (
    <div className="glass-card p-3 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 pb-2">
        <div className="flex items-center gap-2 text-brand-400 font-semibold text-sm">
          <Network className="w-4.5 h-4.5" />
          <span>Topología</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <Legend swatch="bg-brand-500/60" label="Puerto WAN" />
          <Legend swatch="bg-violet-500/60" label="Puerto LAN" />
          <Legend swatch="bg-emerald-400" label="Activo" />
          <Legend swatch="bg-red-400" label="Caído" />
          <Legend swatch="bg-slate-500" label="Deshabilitado o sin dato" />
        </div>
      </div>

      <div className="sm:hidden">
        <TopologyMobile lb={lb} ports={ports} wans={wans} lans={lans} routes={routes} />
      </div>

      <div ref={scroller} className="hidden overflow-x-auto sm:block">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="mx-auto block"
          role="img"
          aria-label={`Topología de ${lb.name}: ${wans.length} enlaces WAN y ${lans.length} redes LAN`}
        >
          {/* Cables, debajo de los nodos */}
          {orderedWans.map((wan, i) => (
            <Cable key={wan.link.interface} from={[wanX(i), 150]} to={[portX.get(wan.link.interface)!, ROUTER_TOP]} state={wan.state} />
          ))}
          {lans.flatMap((lan, index) => lan.ports.map((name) => (
            <Cable
              key={`${index}-${name}`}
              from={[portX.get(name)!, ROUTER_BOTTOM]}
              to={[boxX(index), LAN_TOP]}
              state={ports.find((p) => p.name === name)!.state}
            />
          )))}
          {routes.length > 0 && (
            <path
              d={`M ${routesCenter} ${ROUTER_BOTTOM} V ${LAN_TOP}`}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeDasharray="6 5"
              className="text-slate-500"
            />
          )}

          {/* Salidas a Internet */}
          {orderedWans.map((wan, i) => {
            const x = wanX(i)
            return (
              <g key={wan.link.interface}>
                <Cloud x={x} y={4} state={wan.state} />
                <Line x={x} y={68} text={wan.link.name || `WAN ${wans.indexOf(wan) + 1}`} className="fill-foreground font-bold" />
                <Line x={x} y={83} text={`${wan.link.interface} · ${STATE_LABEL[wan.state]}`} />
                <Line x={x} y={98} text={`IP ${wan.address ?? '—'}`} className="fill-muted-foreground font-mono" />
                <Line x={x} y={113} text={`GW ${wan.gateway ?? '—'}`} className="fill-muted-foreground font-mono" />
                <Line
                  x={x}
                  y={128}
                  text={wan.rxRate === null ? '—' : `↓ ${formatSpeed(wan.rxRate)}  ↑ ${formatSpeed(wan.txRate ?? 0)}`}
                  className="fill-cyan-400 font-mono"
                />
                <Line x={x} y={143} text={wan.roleLabel} className="fill-brand-400 font-semibold" />
              </g>
            )
          })}

          {/* Router */}
          <rect x={20} y={ROUTER_TOP} width={width - 40} height={ROUTER_HEIGHT} rx={14} className="fill-card stroke-slate-600" strokeWidth={2} />
          <text x={center} y={ROUTER_TOP + 26} textAnchor="middle" className="text-sm font-bold fill-foreground">
            {truncate(lb.name, 50)}
            <tspan className="font-normal fill-muted-foreground">
              {lb.hw_model ? ` · ${lb.hw_model}` : ''} · {lb.algorithm === 'failover' ? 'Failover' : 'PCC'}
            </tspan>
          </text>
          {ports.length === 0 && <Line x={center} y={ROUTER_TOP + 70} text="Sin datos de puertos todavía" max={60} />}
          {ports.map((port) => {
            const x = portX.get(port.name)!
            return (
              <g key={port.name}>
                <title>{`${port.name}: ${PORT_USE_LABEL[port.use]} · ${port.use === 'free' && port.state === 'down' ? 'Sin enlace' : STATE_LABEL[port.state]}`}</title>
                <circle
                  cx={x}
                  cy={ROUTER_TOP + 45}
                  r={4}
                  fill="currentColor"
                  className={port.use === 'free' && port.state === 'down' ? STATE_CLASS.unknown : STATE_CLASS[port.state]}
                />
                <rect x={x - 19} y={ROUTER_TOP + 54} width={38} height={30} rx={4} className={PORT_CLASS[port.use]} strokeWidth={1.5} />
                <path d={`M ${x - 10} ${ROUTER_TOP + 62} h 20 v 10 h -5 v 5 h -10 v -5 h -5 z`} className="fill-background" />
                <text x={x} y={ROUTER_TOP + 99} textAnchor="middle" className="text-[10px] font-mono fill-foreground">
                  {truncate(port.name, 8)}
                </text>
                <text x={x} y={ROUTER_TOP + 113} textAnchor="middle" className="text-[9px] uppercase fill-muted-foreground">
                  {PORT_USE_LABEL[port.use]}
                </text>
              </g>
            )
          })}

          {/* Redes LAN */}
          {lans.map((lan, index) => (
            <LanNode key={index} x={boxX(index)} lan={lan} />
          ))}

          {/* Rutas hacia otro MikroTik */}
          {routes.length > 0 && (
            <g>
              <rect x={routesCenter - 140} y={LAN_TOP} width={280} height={NODE_HEIGHT - 4} rx={12} className="fill-card stroke-slate-600" strokeWidth={1.5} />
              <Line x={routesCenter} y={LAN_TOP + 24} text="Otro MikroTik" className="fill-foreground font-bold" />
              {routes.slice(0, 6).map((route, i) => (
                <Line
                  key={`${route.destination}-${route.gateway}`}
                  x={routesCenter}
                  y={LAN_TOP + 46 + i * 16}
                  text={i === 5 && routes.length > 6 ? `y ${routes.length - 5} rutas más` : `${route.destination} → ${route.gateway}`}
                  className="fill-muted-foreground font-mono"
                  max={40}
                />
              ))}
            </g>
          )}
        </svg>
      </div>
        {!online && (
        <p className="text-xs text-amber-400">Sin conexión con el equipo: se muestra la configuración guardada, sin estados.</p>
      )}
      {hasPendingChanges(lb) && (
        <p className="text-xs text-amber-400">
          Hay cambios guardados sin aplicar: el diagrama muestra lo guardado, no necesariamente lo que tiene el equipo.
        </p>
      )}
      {wans.length === 0 && !hasLan && (
        <p className="text-xs text-muted-foreground">No hay enlaces WAN ni LAN configurados. Se configuran con el botón Balancear.</p>
      )}

      {/* Routers aguas abajo vinculados a las LAN del balanceador */}
      {downstreamRouters.length > 0 && (
        <div className="border-t border-border/40 pt-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Waypoints className="h-4 w-4 text-violet-400" />
            <span>Routers conectados aguas abajo ({downstreamRouters.length})</span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {downstreamRouters.map((router) => {
              const matchedLan = lans.find(
                (l) =>
                  (l.config && router.link_info?.lan_interface === lanInterface(l.config)) ||
                  (router.link_info?.lan_name && l.config?.name === router.link_info.lan_name),
              )
              const displayIp = router.link_info?.child_ip || router.lan_ip || router.ip
              const showMgmt = displayIp !== router.ip
              const badgeStatus = (['online', 'offline', 'tunnel_down', 'degraded', 'no_internet', 'unknown'].includes(router.status ?? '')
                ? router.status
                : 'unknown') as 'online' | 'offline' | 'tunnel_down' | 'degraded' | 'no_internet' | 'unknown'
              return (
                <Link
                  key={router.id}
                  to={`/routers/${router.id}`}
                  className="block rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1.5 hover:border-brand-400/50 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground truncate">{router.name}</span>
                    <RouterStatusBadge status={badgeStatus} size="sm" />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-foreground">{displayIp}</span>
                    {(matchedLan || router.link_info?.lan_name || router.link_info?.lan_interface) && (
                      <span className="rounded border border-violet-400/30 bg-violet-500/10 px-1.5 py-0.5 text-[10px] text-violet-300">
                        {router.link_info?.lan_name || matchedLan?.title || router.link_info?.lan_interface}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-muted-foreground">
                    <span>{router.clients} cliente{router.clients === 1 ? '' : 's'}</span>
                    <span className="flex items-center gap-1">
                      {showMgmt && <span className="font-mono">Gestión: {router.ip}</span>}
                      <AccessTypeBadge type={router.access_type} />
                    </span>
                  </div>
                </Link>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function LanNode({ x, lan }: { x: number; lan: TopologyLan }) {
  const config = lan.config
  const limits = config && (config.download_limit_mbps || config.upload_limit_mbps)
    ? `Límite ↓${config.download_limit_mbps ?? '∞'} ↑${config.upload_limit_mbps ?? '∞'} Mbps`
    : null
  const options = [
    config?.vlan_id ? `VLAN ${config.vlan_id}` : null,
    config?.isolated ? 'Aislada' : null,
    limits,
  ].filter(Boolean).join(' · ')

  return (
    <g>
      <rect x={x - 140} y={LAN_TOP} width={280} height={NODE_HEIGHT - 4} rx={12} className="fill-card stroke-violet-400" strokeWidth={1.5} />
      <g transform={`translate(${x - 22} ${LAN_TOP + 10})`} className="text-violet-400">
        <path d="M2 2 H42 V28 H2 Z M16 36 H28 M22 28 V36" fill="none" stroke="currentColor" strokeWidth={2.5} />
      </g>
      <Line x={x} y={LAN_TOP + 66} text={lan.title} className="fill-foreground font-bold" max={40} />
      <Line x={x} y={LAN_TOP + 82} text={lan.ports.join(', ')} className="fill-muted-foreground font-mono" max={40} />
      {config && (
        <>
          <Line x={x} y={LAN_TOP + 98} text={`IP ${config.address}`} className="fill-muted-foreground font-mono" max={40} />
          <Line x={x} y={LAN_TOP + 114} text={config.dhcp ? `DHCP ${config.dhcp.range_start} – ${config.dhcp.range_end}` : 'Sin servidor DHCP'} max={44} />
          <Line x={x} y={LAN_TOP + 130} text={`DNS ${config.client_dns.length ? config.client_dns.join(', ') : 'del router'}`} max={44} />
          {options && <Line x={x} y={LAN_TOP + 148} text={options} className="fill-brand-400 font-semibold" max={46} />}
        </>
      )}
    </g>
  )
}

function Legend({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-sm ${swatch}`} />
      {label}
    </span>
  )
}
