import type { ReactNode } from 'react'
import { ArrowDown, Cloud, Monitor, Router as RouterIcon, Waypoints } from 'lucide-react'
import { formatSpeed } from '@/components/charts/TrafficChart'
import type { TopologyLan, TopologyPort, TopologyWan } from '../topology'
import type { LoadBalancer } from '../types'
import { PORT_USE_LABEL, STATE_CLASS, STATE_LABEL } from './topologyShared'

const PORT_TILE = {
  wan: 'border-brand-400/60 bg-brand-500/15',
  lan: 'border-violet-400/60 bg-violet-500/15',
  free: 'border-border/60 bg-secondary/40',
}

interface TopologyMobileProps {
  lb: LoadBalancer
  ports: TopologyPort[]
  wans: TopologyWan[]
  lans: TopologyLan[]
  routes: Array<{ destination: string; gateway: string }>
}

/** Mismo diagrama en una sola columna, sin desplazamiento horizontal: Internet → router → LAN. */
export function TopologyMobile({ lb, ports, wans, lans, routes }: TopologyMobileProps) {
  return (
    <div className="space-y-2" aria-label={`Topología de ${lb.name}`}>
      {wans.length > 0 && (
        <>
          <div className="space-y-2">
            {wans.map((wan, index) => (
              <div key={wan.link.interface} className="rounded-xl border border-border/60 bg-card p-3">
                <div className="flex items-center gap-3">
                  <Cloud className={`h-8 w-8 shrink-0 ${STATE_CLASS[wan.state]}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-foreground">{wan.link.name || `WAN ${index + 1}`}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{wan.link.interface}</span> ·{' '}
                      <span className={STATE_CLASS[wan.state]}>{STATE_LABEL[wan.state]}</span>
                    </p>
                  </div>
                  <span className="shrink-0 text-[11px] font-semibold text-brand-400">{wan.roleLabel}</span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <div className="truncate">IP {wan.address ?? '—'}</div>
                  <div className="truncate">GW {wan.gateway ?? '—'}</div>
                  <div className="col-span-2 text-cyan-400">
                    {wan.rxRate === null ? '—' : `↓ ${formatSpeed(wan.rxRate)}  ↑ ${formatSpeed(wan.txRate ?? 0)}`}
                  </div>
                </dl>
              </div>
            ))}
          </div>
          <Connector />
        </>
      )}

      <div className="rounded-xl border-2 border-slate-600 bg-card p-3">
        <div className="flex items-center gap-2">
          <RouterIcon className="h-5 w-5 shrink-0 text-brand-400" />
          <p className="min-w-0 flex-1 text-sm font-bold text-foreground">
            <span className="block truncate">{lb.name}</span>
            <span className="block text-[11px] font-normal text-muted-foreground">
              {lb.hw_model ? `${lb.hw_model} · ` : ''}{lb.algorithm === 'failover' ? 'Failover' : 'PCC'}
            </span>
          </p>
        </div>
        {ports.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">Sin datos de puertos todavía</p>
        ) : (
          <ul className="mt-3 grid grid-cols-3 gap-2 min-[420px]:grid-cols-4">
            {ports.map((port) => {
              const idle = port.use === 'free' && port.state === 'down'
              return (
                <li
                  key={port.name}
                  title={`${port.name}: ${PORT_USE_LABEL[port.use]} · ${idle ? 'Sin enlace' : STATE_LABEL[port.state]}`}
                  className={`rounded-lg border px-1.5 py-2 text-center ${PORT_TILE[port.use]}`}
                >
                  <span className={`mx-auto mb-1 block h-2 w-2 rounded-full bg-current ${idle ? STATE_CLASS.unknown : STATE_CLASS[port.state]}`} />
                  <span className="block truncate font-mono text-[10px] text-foreground">{port.name}</span>
                  <span className="block text-[9px] uppercase text-muted-foreground">{PORT_USE_LABEL[port.use]}</span>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {(lans.length > 0 || routes.length > 0) && <Connector />}

      <div className="space-y-2">
        {lans.map((lan, index) => <LanCard key={index} lan={lan} />)}
        {routes.length > 0 && (
          <div className="rounded-xl border border-border/60 bg-card p-3">
            <p className="mb-1.5 flex items-center gap-2 text-sm font-bold text-foreground">
              <Waypoints className="h-4 w-4 text-slate-400" /> Otro MikroTik
            </p>
            <ul className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
              {routes.map((route) => (
                <li key={`${route.destination}-${route.gateway}`} className="break-all">{route.destination} → {route.gateway}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}

function Connector() {
  return (
    <div className="flex flex-col items-center text-slate-500" aria-hidden="true">
      <span className="h-3 w-0.5 bg-current" />
      <ArrowDown className="-mt-1 h-4 w-4" />
    </div>
  )
}

function LanCard({ lan }: { lan: TopologyLan }) {
  const config = lan.config
  const limits = config && (config.download_limit_mbps || config.upload_limit_mbps)
    ? `Límite ↓${config.download_limit_mbps ?? '∞'} ↑${config.upload_limit_mbps ?? '∞'} Mbps`
    : null
  const options = [config?.vlan_id ? `VLAN ${config.vlan_id}` : null, config?.isolated ? 'Aislada' : null, limits].filter(Boolean)

  return (
    <div className="rounded-xl border border-violet-400/60 bg-card p-3">
      <p className="flex items-center gap-2 text-sm font-bold text-foreground">
        <Monitor className="h-4 w-4 shrink-0 text-violet-400" />
        <span className="min-w-0 break-words">{lan.title}</span>
      </p>
      <Detail mono>{lan.ports.join(', ')}</Detail>
      {config && (
        <>
          <Detail mono>IP {config.address}</Detail>
          <Detail>{config.dhcp ? `DHCP ${config.dhcp.range_start} – ${config.dhcp.range_end}` : 'Sin servidor DHCP'}</Detail>
          <Detail>DNS {config.client_dns.length ? config.client_dns.join(', ') : 'del router'}</Detail>
          {options.length > 0 && <p className="mt-1 text-[11px] font-semibold text-brand-400">{options.join(' · ')}</p>}
        </>
      )}
    </div>
  )
}

function Detail({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return <p className={`mt-0.5 break-words text-[11px] text-muted-foreground ${mono ? 'font-mono' : ''}`}>{children}</p>
}
