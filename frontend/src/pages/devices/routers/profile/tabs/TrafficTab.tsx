import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Users, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { InterfaceRates, RouterTopology } from '../topologyTypes'
import { PERIOD_OPTIONS, type CommercialStats, type RouterStats, type StatsPeriod } from '../statistics/statsTypes'
import { TrafficSummaryCards } from '../statistics/SummaryCards'
import { TrafficHistoryCard } from '../statistics/TrafficHistoryCard'
import { TopClientsCard } from '../statistics/TopClientsCard'
import { InterfacesCard } from '../statistics/InterfacesCard'
import { PeakHoursCard } from '../statistics/PeakHoursCard'
import { ConsumptionCard } from '@/pages/devices/shared/ConsumptionCard'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { AppUsageCard } from '../statistics/AppUsageCard'

/** Cliente con tráfico en vivo (mensaje del WebSocket del router). */
export interface LiveClient {
  client_id: string
  name: string
  rx_rate: number
  tx_rate: number
  rx_bytes: number
  tx_bytes: number
}

interface TrafficTabProps {
  routerId: string | undefined
  liveClients: LiveClient[]
  bridgeBytes: { rx: number; tx: number } | null
  interfaceRates: InterfaceRates
  interfaceHistory: Record<string, TrafficDataPoint[]>
  pollingPaused: boolean
  trafficAccounting?: string
}

// Qué esperar del ranking según el modo de registro de tráfico del router.
function emptyRankingHint(mode: string | undefined): { title: string; detail: string; waiting: boolean } {
  if (mode === 'none') {
    return {
      title: 'El registro de tráfico está desactivado en este router.',
      detail: 'Elige API RouterOS, Traffic Flow o Queue Accounting en Ajustes de router para medir el consumo por cliente.',
      waiting: false,
    }
  }
  if (mode === 'api') {
    return {
      title: 'Esperando datos de la API del router…',
      detail: 'ISPSETUP lee las conexiones del router en cada sondeo. Si no aparece nada, revisa que el servicio API esté habilitado y que el usuario pueda leer el firewall.',
      waiting: true,
    }
  }
  if (mode === 'queue_accounting') {
    return {
      title: 'Esperando datos de las colas…',
      detail: 'El consumo se lee de los contadores de las colas de cada cliente; si no aparece, sincroniza las colas en Ajustes de router.',
      waiting: true,
    }
  }
  return {
    title: 'Esperando flujos de Traffic Flow del router…',
    detail: 'Si no aparecen, revisa que el router pueda alcanzar la IP y el puerto UDP del colector de ISPSETUP.',
    waiting: true,
  }
}

/** Pestaña Tráfico: cuánto consume la red y quién, ahora y en el periodo elegido. */
export function TrafficTab({
  routerId, liveClients, interfaceRates, interfaceHistory, pollingPaused, trafficAccounting,
}: TrafficTabProps) {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<StatsPeriod>('24h')
  const periodLabel = PERIOD_OPTIONS.find((option) => option.id === period)?.label ?? ''
  const hour12 = useTimeFormat() === '12H'

  const { data: stats, isLoading: loadingStats } = useQuery<RouterStats>({
    queryKey: ['router-stats', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
  })
  const { data: commercial } = useQuery<CommercialStats>({
    queryKey: ['router-stats-commercial', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/commercial`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 120_000,
  })
  const { data: series = [], isLoading: loadingSeries } = useQuery<TrafficDataPoint[]>({
    queryKey: ['router-traffic-history', routerId, period],
    queryFn: async () => (await api.get(`/traffic/router/${routerId}`, { params: { range: period } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
  })
  const { data: topology } = useQuery<RouterTopology>({
    queryKey: ['router-topology', routerId],
    queryFn: async () => (await api.get(`/routers/${routerId}/topology`)).data,
    refetchInterval: pollingPaused ? false : 30_000,
    retry: false,
  })

  const hasLive = liveClients.length > 0
  const peak = (key: 'rx_rate' | 'tx_rate') => (series.length ? Math.max(...series.map((point) => point[key] ?? 0)) : null)
  const hint = emptyRankingHint(trafficAccounting)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Tráfico del router</h2>
        <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Periodo">
          {PERIOD_OPTIONS.map((option) => (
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

      <TrafficSummaryCards
        liveDownload={hasLive ? liveClients.reduce((sum, c) => sum + (c.rx_rate ?? 0), 0) : null}
        liveUpload={hasLive ? liveClients.reduce((sum, c) => sum + (c.tx_rate ?? 0), 0) : null}
        peakDownload={peak('rx_rate')}
        peakUpload={peak('tx_rate')}
        volumeBytes={stats?.top.ready ? stats.top.total_bytes : null}
        periodLabel={periodLabel}
      />

      <TrafficHistoryCard series={series} period={period} isLoading={loadingSeries} />

      {stats?.consumption && (
        <ConsumptionCard
          consumption={stats.consumption}
          items={[{ name: 'total', label: 'Clientes del router' }]}
          allNames={['total']}
          periodLabel={periodLabel}
          hour12={hour12}
        />
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <TopClientsCard top={stats?.top} periodLabel={periodLabel} isLoading={loadingStats} />
        <AppUsageCard routerId={routerId} period={period} periodLabel={periodLabel} pollingPaused={pollingPaused} />        
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <InterfacesCard ports={topology?.ports} rates={interfaceRates} history={interfaceHistory} />
        <PeakHoursCard data={commercial?.peak_hours} periodLabel={periodLabel} />
      </div>

      {/* Top 10 Clientes Activos por Consumo en vivo */}
      <div className="glass-card p-5 border border-border/40 space-y-4 font-sans">
        <h3 className="text-sm font-semibold text-foreground border-b border-border/40 pb-2.5 flex items-center gap-2">
          <Users className="w-4 h-4 text-brand-400" />
          Tráfico en vivo por cliente (Top 10)
        </h3>

        {liveClients.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground space-y-1">
            <p className="flex items-center justify-center gap-2 text-foreground">
              {hint.waiting && <Loader2 className="w-4 h-4 animate-spin text-brand-400" />}
              {hint.title}
            </p>
            <p>{hint.detail}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Tasa Descarga (RX)</th>
                  <th>Tasa Subida (TX)</th>
                  <th>Consumo Total</th>
                </tr>
              </thead>
              <tbody>
                {liveClients.slice(0, 10).map((lc) => (
                  <tr
                    key={lc.client_id}
                    onClick={() => navigate(`/clients/${lc.client_id}`)}
                    className="hover:bg-secondary/40 cursor-pointer transition-colors"
                  >
                    <td className="font-semibold text-sm text-foreground">{lc.name}</td>
                    <td className="font-mono text-xs text-cyan-400 font-bold">{formatSpeed(lc.rx_rate)}</td>
                    <td className="font-mono text-xs text-violet-400 font-bold">{formatSpeed(lc.tx_rate)}</td>
                    <td className="font-mono text-xs text-muted-foreground">{formatBytes(lc.rx_bytes + lc.tx_bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
