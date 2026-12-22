import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertCircle, PlugZap, Waypoints } from 'lucide-react'
import api from '@/services/api'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { formatUptime } from '@/lib/utils'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { ResourcesCard, type DeviceResources } from '@/pages/devices/shared/ResourcesCard'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { PortStatusBadge } from '../PortStatusBadge'
import type { LbInterface, LoadBalancer } from '../types'
import { useLbOverview } from '../info/useLbOverview'
import { OutagesCard } from '../statistics/OutagesCard'
import { formatDuration, LB_PERIOD_OPTIONS, ROLE_LABEL, type LbStatsPeriod, type LoadBalancerStats } from '../statistics/statsData'

type BadgeStatus = Parameters<typeof RouterStatusBadge>[0]['status']

interface StatisticsTabProps {
  loadBalancerId: string | undefined
  lb: LoadBalancer
  interfaces: LbInterface[]
  pollingPaused: boolean
}

function availabilityTone(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return 'text-foreground'
  if (pct >= 99.5) return 'text-emerald-400'
  return pct >= 95 ? 'text-amber-400' : 'text-red-400'
}

/** Pestaña Estadísticas del balanceador: salud, disponibilidad del equipo, estabilidad por interfaz y alcance aguas abajo. */
export function StatisticsTab({ loadBalancerId: id, lb, interfaces, pollingPaused }: StatisticsTabProps) {
  const hour12 = useTimeFormat() === '12H'
  const [period, setPeriod] = useState<LbStatsPeriod>('24h')
  const periodLabel = LB_PERIOD_OPTIONS.find((option) => option.id === period)?.label ?? ''

  const { data: overview } = useLbOverview(id, pollingPaused, period)

  const { data: stats, isError, error, isPlaceholderData } = useQuery<LoadBalancerStats>({
    queryKey: ['load-balancer-stats', id, period, null],
    queryFn: async () => (await api.get(`/load-balancers/${id}/stats`, { params: { range: period } })).data,
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: !pollingPaused && (period === '1h' || period === '24h') ? 60_000 : false,
  })

  const { data: resources } = useQuery<DeviceResources>({
    queryKey: ['load-balancer-stats-resources', id, period],
    queryFn: async () => (await api.get(`/load-balancers/${id}/stats/resources`, { params: { period } })).data,
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: pollingPaused ? false : 10_000, // el backend muestrea bajo demanda
  })

  const formatMoment = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12 }) : '—'

  const deviceAvailability = overview?.availability
  const deviceOutages = deviceAvailability?.recent_outages ?? []
  const routers = overview?.routers ?? []
  const routersDown = routers.filter((r) => r.status && r.status !== 'online').length
  const clientsTotal = overview?.clients_total ?? 0

  const configured = stats?.interfaces ?? []
  const wanConfigured = configured.filter((i) => i.role === 'wan')
  const measuredLinks = (wanConfigured.length > 0 ? wanConfigured : configured).filter((i) => i.availability_pct !== null)
  const avgLinkAvailability = measuredLinks.length
    ? measuredLinks.reduce((acc, i) => acc + (i.availability_pct ?? 0), 0) / measuredLinks.length
    : null
  const totalPortOutages = configured.reduce((acc, i) => acc + i.outages, 0)

  const wanLinks = lb.wan_links ?? []
  const wanUpCount = wanLinks.filter((w) => {
    const live = interfaces.find((i) => i.name === w.interface)
    return live?.running && !live.disabled
  }).length
  const runningPortsCount = interfaces.filter((i) => i.running && !i.disabled).length

  return (
    <div className={`space-y-6 transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
      {/* Encabezado y selector de periodo (mismo patrón que Estadísticas de Router) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Resumen del balanceador</h2>
        <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Periodo">
          {LB_PERIOD_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={period === option.id}
              onClick={() => setPeriod(option.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${period === option.id
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tarjetas de salud y alcance */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label={`Disponibilidad · ${periodLabel}`}
          hint={deviceAvailability
            ? (deviceAvailability.outages
              ? `${deviceAvailability.outages} caída${deviceAvailability.outages === 1 ? '' : 's'} · ${formatDuration(deviceAvailability.down_seconds)}`
              : 'Sin caídas del equipo')
            : 'Midiendo conectividad'}
        >
          <span className={availabilityTone(deviceAvailability?.availability_pct)}>
            {deviceAvailability?.availability_pct == null ? '—' : `${deviceAvailability.availability_pct}%`}
          </span>
        </SummaryCard>

        <SummaryCard
          label="Tiempo activo"
          hint={lb.ros_version ? `RouterOS ${lb.ros_version}${lb.hw_model ? ` · ${lb.hw_model}` : ''}` : 'Desde el último reinicio'}
        >
          {lb.uptime ? formatUptime(lb.uptime) : '—'}
        </SummaryCard>

        <SummaryCard
          label={`Estabilidad de enlaces · ${periodLabel}`}
          hint={wanLinks.length > 0
            ? `${wanUpCount} de ${wanLinks.length} WAN con enlace · ${totalPortOutages} caída${totalPortOutages === 1 ? '' : 's'} de puerto`
            : `${runningPortsCount} de ${interfaces.length} puertos activos`}
        >
          <span className={availabilityTone(avgLinkAvailability)}>
            {avgLinkAvailability !== null
              ? `${avgLinkAvailability.toFixed(2)}%`
              : wanLinks.length > 0
                ? `${wanUpCount}/${wanLinks.length}`
                : interfaces.length > 0
                  ? `${runningPortsCount}/${interfaces.length}`
                  : '—'}
          </span>
        </SummaryCard>

        <SummaryCard
          label="Alcance aguas abajo"
          hint={overview
            ? `${clientsTotal} cliente${clientsTotal === 1 ? '' : 's'} detrás${routersDown ? ` · ${routersDown} router${routersDown === 1 ? '' : 's'} sin línea` : ''}`
            : 'Calculando alcance'}
        >
          {overview ? `${routers.length} router${routers.length === 1 ? '' : 's'}` : '—'}
        </SummaryCard>
      </div>

      {/* Estado del equipo: CPU, memoria, disco, temperatura y concesiones DHCP */}
      <ResourcesCard data={resources} period={period} kind="load_balancer" />

      {/* Salud y disponibilidad por interfaz */}
      {isError ? (
        <div className="glass-card p-6 flex items-center gap-2 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>
            {(error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail?.toString()
              || 'No se pudo cargar la disponibilidad por interfaz.'}
          </span>
        </div>
      ) : configured.length > 0 ? (
        <>
          <section className="glass-card p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Disponibilidad por interfaz · {periodLabel}</h3>
              <p className="text-[11px] text-muted-foreground">
                Tiempo con enlace activo, caídas registradas y cobertura de monitoreo de cada puerto configurado.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Interfaz</th>
                    <th>Rol</th>
                    <th>Estado actual</th>
                    <th>Disponibilidad</th>
                    <th>Caídas</th>
                    <th>Tiempo caído</th>
                    <th className="hidden sm:table-cell">Cobertura</th>
                  </tr>
                </thead>
                <tbody className="text-xs">
                  {configured.map((item) => {
                    const live = interfaces.find((i) => i.name === item.name)
                    return (
                      <tr key={item.name}>
                        <td>
                          <div className="font-semibold text-foreground">{item.label || item.name}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {item.name}{live?.address ? ` · ${live.address}` : ''}
                          </div>
                        </td>
                        <td className="text-muted-foreground">{ROLE_LABEL[item.role]}</td>
                        <td>
                          {live ? (
                            <PortStatusBadge running={live.running} disabled={live.disabled} />
                          ) : (
                            <span className="text-muted-foreground">Sin dato</span>
                          )}
                        </td>
                        <td className={`font-mono font-semibold ${availabilityTone(item.availability_pct)}`}>
                          {item.availability_pct === null ? '—' : `${item.availability_pct}%`}
                        </td>
                        <td className="font-mono text-foreground">{item.outages}</td>
                        <td className="font-mono text-muted-foreground">
                          {item.down_seconds ? formatDuration(item.down_seconds) : '0'}
                        </td>
                        <td className="hidden sm:table-cell font-mono text-muted-foreground">{item.coverage_pct}%</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <OutagesCard
            outages={stats?.outages ?? []}
            items={configured}
            periodLabel={periodLabel}
            formatMoment={formatMoment}
          />
        </>
      ) : interfaces.length > 0 ? (
        <section className="glass-card p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Estado de puertos detectados</h3>
            <p className="text-[11px] text-muted-foreground">
              Estado actual de las interfaces del equipo. Si configuras los enlaces WAN y LAN en Ajustes, se medirá la disponibilidad histórica por rol.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Interfaz</th>
                  <th>Dirección IP</th>
                  <th>Gateway</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody className="text-xs font-mono">
                {interfaces.map((iface) => (
                  <tr key={iface.name}>
                    <td className="font-semibold text-foreground">{iface.name}</td>
                    <td className="text-muted-foreground">{iface.address || '—'}</td>
                    <td className="text-muted-foreground">{iface.gateway || '—'}</td>
                    <td className="font-sans">
                      <PortStatusBadge running={iface.running} disabled={iface.disabled} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Caídas generales de conectividad del balanceador */}
      <section className="glass-card p-5 space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <PlugZap className="h-4 w-4 text-brand-400" /> Caídas del equipo · {periodLabel}
        </h3>
        {deviceAvailability?.availability_pct === null ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Aún no hay historial de conexión suficiente para medir la disponibilidad del equipo.
          </p>
        ) : deviceOutages.length === 0 ? (
          <p className="py-6 text-center text-xs text-emerald-400">Sin caídas del equipo en este periodo.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Inicio</th>
                  <th>Fin</th>
                  <th>Duración</th>
                </tr>
              </thead>
              <tbody className="font-mono text-xs">
                {deviceOutages.map((outage) => (
                  <tr key={outage.started_at}>
                    <td>{formatMoment(outage.started_at)}</td>
                    <td>{outage.ongoing ? <span className="text-red-400 font-sans">En curso</span> : formatMoment(outage.ended_at)}</td>
                    <td className="text-foreground">{formatDuration(outage.duration_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {/* Routers aguas abajo y clientes que dependen del balanceador */}
      <section className="glass-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Waypoints className="h-4 w-4 text-brand-400" /> Routers conectados ({routers.length})
            </h3>
            <p className="text-[11px] text-muted-foreground">
              Equipos aguas abajo y distribución de clientes que dependen de este balanceador.
            </p>
          </div>
        </div>
        {routers.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            Ningún router declara colgar de este balanceador todavía.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Router</th>
                  <th>IP / Red LAN</th>
                  <th>Clientes</th>
                  <th className="hidden sm:table-cell">Estáticos · PPPoE</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody className="text-xs">
                {routers.map((router) => {
                  const networkIp = router.link_info?.child_ip || router.lan_ip || router.ip
                  return (
                    <tr key={router.id}>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link to={`/routers/${router.id}`} className="font-semibold text-foreground hover:underline">
                            {router.name}
                          </Link>
                          <AccessTypeBadge type={router.access_type} />
                        </div>
                      </td>
                      <td className="font-mono text-muted-foreground">
                        <span>{networkIp}</span>
                        {router.link_info?.lan_name && (
                          <span className="ml-1.5 rounded border border-violet-400/30 bg-violet-500/10 px-1.5 py-0.5 font-sans text-[10px] text-violet-300">
                            {router.link_info.lan_name}
                          </span>
                        )}
                      </td>
                      <td className="font-mono font-semibold text-foreground">{router.clients}</td>
                      <td className="hidden sm:table-cell font-mono text-muted-foreground">
                        {router.static} · {router.pppoe}
                      </td>
                      <td>
                        {router.status ? <RouterStatusBadge status={router.status as BadgeStatus} size="sm" /> : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

function SummaryCard({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="glass-card p-4 space-y-1">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="text-lg font-semibold text-foreground font-mono leading-tight">{children}</div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}
