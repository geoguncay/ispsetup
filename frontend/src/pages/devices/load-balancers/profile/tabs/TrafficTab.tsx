import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Activity, AlertCircle, Loader2 } from 'lucide-react'
import api from '@/services/api'
import TrafficChart, { formatSpeed } from '@/components/charts/TrafficChart'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { BandwidthGaugeCard } from '@/pages/devices/shared/BandwidthGaugeCard'
import { ConsumptionCard } from '@/pages/devices/shared/ConsumptionCard'
import { DeviceLatencyCard } from '@/pages/devices/shared/DeviceLatencyCard'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { DeviceResources } from '@/pages/devices/shared/ResourcesCard'
import { PortStatusBadge } from '../PortStatusBadge'
import type { LbInterface, LoadBalancer } from '../types'
import { InterfaceStatsCard } from '../statistics/InterfaceStatsCard'
import { WanShareCard } from '../statistics/WanShareCard'
import {
  LB_PERIOD_OPTIONS, periodSeries, ROLE_LABEL, summedInterfaces, sumLiveRates, visibleInterfaces,
  type InterfaceFilter, type InterfaceStats, type LbStatsPeriod, type LoadBalancerStats,
} from '../statistics/statsData'

interface TrafficTabProps {
  loadBalancerId: string | undefined
  lb: LoadBalancer
  interfaces: LbInterface[]
  pollingPaused: boolean
}

/** Pestaña Tráfico del balanceador: velocidad actual, medidor de capacidad, latencia, serie histórica, reparto WAN y consumo. */
export function TrafficTab({ loadBalancerId: id, lb, interfaces, pollingPaused }: TrafficTabProps) {
  const hour12 = useTimeFormat() === '12H'
  const [period, setPeriod] = useState<LbStatsPeriod>('24h')
  const [filter, setFilter] = useState<InterfaceFilter>('all')

  const { data: stats, isLoading, isError, error, isPlaceholderData } = useQuery<LoadBalancerStats>({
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
    refetchInterval: pollingPaused ? false : 60_000,
  })

  const formatMoment = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12 }) : '—'

  const all = stats?.interfaces ?? []
  // Si la interfaz elegida deja de estar configurada se vuelve a "Todas".
  const activeFilter = ['all', 'wan', 'lan'].includes(filter) || all.some((i) => i.name === filter) ? filter : 'all'
  const visible = visibleInterfaces(all, activeFilter)
  const summed = summedInterfaces(all, activeFilter)

  const seriesFor = (items: InterfaceStats[]) => (stats ? periodSeries(stats, items) : [])
  const chart = seriesFor(summed)

  const current = sumLiveRates(summed, interfaces)
  const total = (key: 'download_bytes' | 'upload_bytes') => summed.reduce((acc, i) => acc + i[key], 0)
  const peakDown = summed.reduce<InterfaceStats | null>(
    (best, i) => ((i.download_peak_bps ?? -1) > (best?.download_peak_bps ?? -1) ? i : best), null,
  )
  const peakUp = summed.reduce<InterfaceStats | null>(
    (best, i) => ((i.upload_peak_bps ?? -1) > (best?.upload_peak_bps ?? -1) ? i : best), null,
  )
  const periodLabel = LB_PERIOD_OPTIONS.find((p) => p.id === period)?.label ?? ''

  const summedNote = summed.length > 1
    ? `Suma de ${summed.map((i) => i.label || i.name).join(', ')}`
    : summed[0] ? summed[0].label || summed[0].name : ''

  // Capacidad configurada en Mbps: prioriza Download/Upload Capacity del formulario y respalda con la suma de enlaces WAN.
  const wanSumMbps = (() => {
    const wanLinks = lb.wan_links ?? []
    if (!wanLinks.length) return null
    const matching = activeFilter === 'all' || activeFilter === 'wan' || activeFilter === 'lan'
      ? wanLinks
      : wanLinks.filter((w) => w.interface === activeFilter)
    const sum = matching.reduce((acc, w) => acc + (w.speed_mbps && w.speed_mbps > 0 ? w.speed_mbps : 0), 0)
    return sum > 0 ? sum : null
  })()
  const singleWan = activeFilter !== 'all' && activeFilter !== 'wan' && activeFilter !== 'lan'
  const capacityDownMbps = singleWan
    ? wanSumMbps ?? (lb.bandwidth_down && lb.bandwidth_down > 0 ? lb.bandwidth_down : null)
    : (lb.bandwidth_down && lb.bandwidth_down > 0 ? lb.bandwidth_down : wanSumMbps)
  const capacityUpMbps = singleWan
    ? wanSumMbps ?? (lb.bandwidth_up && lb.bandwidth_up > 0 ? lb.bandwidth_up : null)
    : (lb.bandwidth_up && lb.bandwidth_up > 0 ? lb.bandwidth_up : wanSumMbps)

  const fallbackTarget = lb.ping_target?.trim() || '1.1.1.1'

  // Cuando aún no hay roles WAN/LAN configurados, tomamos la WAN por defecto o el primer puerto activo para el medidor en vivo.
  const unconfiguredLive = (() => {
    if (interfaces.length === 0) return null
    const defWan = lb.default_wan_interface || 'ether1'
    const primary = interfaces.find((i) => i.name === defWan && i.running) ?? interfaces.find((i) => i.running && !i.disabled)
    return primary ? { download: primary.rx_rate, upload: primary.tx_rate } : { download: 0, upload: 0 }
  })()

  return (
    <div className="space-y-6">
      {/* Encabezado, filtro de interfaz y selector de periodo (1 hora, 24 horas, 7 días, 30 días) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Tráfico del balanceador</h2>
        <div className="flex flex-wrap items-center gap-2">
          {all.length > 0 && (
            <select
              aria-label="Interfaces"
              value={activeFilter}
              onChange={(e) => setFilter(e.target.value)}
              className="input-field w-auto text-xs py-1.5"
            >
              <option value="all">Todas las interfaces</option>
              <option value="wan">Solo WAN</option>
              <option value="lan">Solo LAN</option>
              {all.map((i) => (
                <option key={i.name} value={i.name}>{ROLE_LABEL[i.role]} · {i.label ? `${i.label} (${i.name})` : i.name}</option>
              ))}
            </select>
          )}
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
      </div>

      {isError ? (
        <Message icon={<AlertCircle className="w-8 h-8 text-destructive" />}>
          {(error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail?.toString()
            || 'No se pudo cargar el tráfico del balanceador.'}
        </Message>
      ) : isLoading || !stats ? (
        <Message icon={<Loader2 className="w-8 h-8 animate-spin" />}>Cargando tráfico...</Message>
      ) : all.length === 0 ? (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 items-stretch">
            <div className="xl:col-span-2">
              <UnconfiguredInterfacesTraffic interfaces={interfaces} />
            </div>
            <BandwidthGaugeCard
              downloadBps={unconfiguredLive?.download ?? null}
              uploadBps={unconfiguredLive?.upload ?? null}
              capacityDownMbps={capacityDownMbps}
              capacityUpMbps={capacityUpMbps}
              peakDownBps={peakDown?.download_peak_bps ?? null}
              peakUpBps={peakUp?.upload_peak_bps ?? null}
            />
          </div>
          <DeviceLatencyCard latency={resources?.latency} fallbackTarget={fallbackTarget} />
        </div>
      ) : (
        <div className={`space-y-5 transition-opacity ${isPlaceholderData ? 'opacity-50' : ''}`}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <SummaryTile
              label="Tráfico ahora"
              value={current ? <>↓ {formatSpeed(current.download)}<br />↑ {formatSpeed(current.upload)}</> : '—'}
              detail={summedNote || 'Sin lectura actual'}
            />
            <SummaryTile
              label={`Pico · ${periodLabel}`}
              value={peakDown?.download_peak_bps != null || peakUp?.upload_peak_bps != null
                ? (
                  <>
                    ↓ {peakDown?.download_peak_bps != null ? formatSpeed(peakDown.download_peak_bps) : '—'}
                    <br />
                    ↑ {peakUp?.upload_peak_bps != null ? formatSpeed(peakUp.upload_peak_bps) : '—'}
                  </>
                )
                : '—'}
              detail={peakDown?.download_peak_at ? `${peakDown.label || peakDown.name} · ${formatMoment(peakDown.download_peak_at)}` : 'Sin datos en el periodo'}
            />
            <SummaryTile
              label={`Consumo · ${periodLabel}`}
              value={formatBytes(total('download_bytes') + total('upload_bytes'))}
              detail={`↓ ${formatBytes(total('download_bytes'))} · ↑ ${formatBytes(total('upload_bytes'))}`}
            />
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 items-stretch">
            <section className="glass-card p-5 space-y-3 xl:col-span-2 flex flex-col justify-between">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Historial de tráfico</h3>
                  <p className="text-[11px] text-muted-foreground">{summedNote}</p>
                </div>
                <div className="flex flex-wrap items-center gap-4 font-mono text-xs">
                  <span>
                    <span className="inline-block w-2 h-2 rounded-full bg-cyan-400 mr-1.5" />
                    <span className="text-muted-foreground mr-1">RX</span>
                    <strong className="text-cyan-400 font-semibold">{formatSpeed(current?.download ?? 0)}</strong>
                  </span>
                  <span>
                    <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 mr-1.5" />
                    <span className="text-muted-foreground mr-1">TX</span>
                    <strong className="text-emerald-400 font-semibold">{formatSpeed(current?.upload ?? 0)}</strong>
                  </span>
                </div>
              </div>
              {chart.some((d) => d.rx_rate !== null) ? (
                <TrafficChart data={chart} range={period} height={280} animate={false} />
              ) : (
                <p className="py-16 text-center text-xs text-muted-foreground">
                  Sin datos en este periodo.
                </p>
              )}
            </section>

            <BandwidthGaugeCard
              downloadBps={current?.download ?? null}
              uploadBps={current?.upload ?? null}
              capacityDownMbps={capacityDownMbps}
              capacityUpMbps={capacityUpMbps}
              peakDownBps={peakDown?.download_peak_bps ?? null}
              peakUpBps={peakUp?.upload_peak_bps ?? null}
            />
          </div>

          <DeviceLatencyCard latency={resources?.latency} fallbackTarget={fallbackTarget} />

          {(activeFilter === 'all' || activeFilter === 'wan') && stats.wan_share.length > 0 && (
            <WanShareCard shares={stats.wan_share} periodLabel={periodLabel} />
          )}

          <ConsumptionCard
            consumption={stats.consumption}
            items={summed}
            allNames={all.map((i) => i.name)}
            periodLabel={periodLabel}
            hour12={hour12}
          />

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visible.map((item) => (
              <InterfaceStatsCard
                key={item.name}
                item={item}
                live={interfaces.find((i) => i.name === item.name)}
                series={seriesFor([item])}
                formatMoment={formatMoment}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Vista de tráfico en vivo por puerto cuando aún no se han asignado roles WAN/LAN en Ajustes. */
function UnconfiguredInterfacesTraffic({ interfaces }: { interfaces: LbInterface[] }) {
  if (interfaces.length === 0) {
    return (
      <Message icon={<Activity className="w-8 h-8 opacity-40" />}>
        Esperando lecturas de tráfico de las interfaces del equipo…
      </Message>
    )
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Mostrando tráfico en vivo por puerto detectado. Si configuras los enlaces WAN y LAN en <strong>Ajustes</strong>, también verás el historial consolidado, el reparto entre WAN y el consumo por periodo.
      </p>
      <div className="glass-card overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th>Interfaz</th>
              <th>IP</th>
              <th>Estado</th>
              <th>Tasa RX</th>
              <th>Tasa TX</th>
              <th>Acumulado RX / TX</th>
            </tr>
          </thead>
          <tbody className="text-xs font-mono">
            {interfaces.map((iface) => (
              <tr key={iface.name}>
                <td className="font-semibold text-foreground">{iface.name}</td>
                <td className="text-muted-foreground">{iface.address || '—'}</td>
                <td className="font-sans">
                  <PortStatusBadge running={iface.running} disabled={iface.disabled} />
                </td>
                <td className="text-cyan-400 font-semibold">{formatSpeed(iface.rx_rate)}</td>
                <td className="text-violet-400 font-semibold">{formatSpeed(iface.tx_rate)}</td>
                <td className="text-muted-foreground">
                  ↓ {formatBytes(iface.rx_bytes)} · ↑ {formatBytes(iface.tx_bytes)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function SummaryTile({ label, value, detail }: { label: string; value: React.ReactNode; detail: string }) {
  return (
    <div className="glass-card p-4 space-y-1">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="text-lg font-semibold text-foreground font-mono leading-tight">{value}</div>
      <p className="text-[11px] text-muted-foreground">{detail}</p>
    </div>
  )
}

function Message({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="glass-card p-10 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground h-full justify-center">
      {icon}
      <p>{children}</p>
    </div>
  )
}
