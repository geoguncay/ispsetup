import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Users, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import { DonutChart } from '../DonutChart'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { Client } from '../types'
import type { InterfaceRates, RouterTopology } from '../topologyTypes'
import { PERIOD_OPTIONS, type CommercialStats, type RouterResources, type RouterStats, type StatsPeriod } from '../statistics/statsTypes'
import { ResourcesCard } from '../statistics/ResourcesCard'
import { PlanMixCard } from '../statistics/PlanMixCard'
import { UpgradeCandidatesCard } from '../statistics/UpgradeCandidatesCard'
import { PeakHoursCard } from '../statistics/PeakHoursCard'
import { InactiveClientsCard } from '../statistics/InactiveClientsCard'
import { SummaryCards } from '../statistics/SummaryCards'
import { TrafficHistoryCard } from '../statistics/TrafficHistoryCard'
import { TopClientsCard } from '../statistics/TopClientsCard'
import { InterfacesCard } from '../statistics/InterfacesCard'
import { OutagesCard } from '../statistics/OutagesCard'

interface StatsTabProps {
  routerId: string | undefined
  router: any
  allClients: Client[]
  liveClients: any[]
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
      detail: 'Elige Traffic Flow o Queue Accounting en Ajustes de router para medir el consumo por cliente.',
      waiting: false,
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

export function StatsTab({
  routerId, router, allClients, liveClients, bridgeBytes, interfaceRates, interfaceHistory, pollingPaused, trafficAccounting,
}: StatsTabProps) {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<StatsPeriod>('24h')
  const periodLabel = PERIOD_OPTIONS.find((option) => option.id === period)?.label ?? ''

  const { data: stats, isLoading: loadingStats } = useQuery<RouterStats>({
    queryKey: ['router-stats', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
  })
  const { data: resources } = useQuery<RouterResources>({
    queryKey: ['router-stats-resources', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/resources`, { params: { period } })).data,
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

  const activeClients = allClients.filter((c) => c.active).length
  const inactiveClients = allClients.length - activeClients
  const totalClients = allClients.length
  const activePercentage = totalClients > 0 ? (activeClients / totalClients) * 100 : 0

  const totalRxBytes = bridgeBytes?.rx ?? 0
  const totalTxBytes = bridgeBytes?.tx ?? 0
  const totalBytes = totalRxBytes + totalTxBytes
  const rxBytesPct = totalBytes > 0 ? (totalRxBytes / totalBytes) * 100 : 50

  const hasLive = liveClients.length > 0
  const peak = (key: 'rx_rate' | 'tx_rate') => (series.length ? Math.max(...series.map((point) => point[key] ?? 0)) : null)

  return (
            <div className="space-y-6">
              {/* Periodo de todas las tarjetas */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-foreground">Resumen del router</h2>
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

              <SummaryCards
                total={totalClients}
                active={activeClients}
                liveDownload={hasLive ? liveClients.reduce((sum, c) => sum + (c.rx_rate ?? 0), 0) : null}
                liveUpload={hasLive ? liveClients.reduce((sum, c) => sum + (c.tx_rate ?? 0), 0) : null}
                peakDownload={peak('rx_rate')}
                peakUpload={peak('tx_rate')}
                volumeBytes={stats?.top.ready ? stats.top.total_bytes : null}
                uptime={router?.uptime}
                availability={stats?.availability}
                periodLabel={periodLabel}
              />

              <TrafficHistoryCard series={series} period={period} isLoading={loadingSeries} />

              <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
                <TopClientsCard top={stats?.top} periodLabel={periodLabel} isLoading={loadingStats} />
                <InterfacesCard ports={topology?.ports} rates={interfaceRates} history={interfaceHistory} />
              </div>

              <ResourcesCard data={resources} period={period} />

              <OutagesCard availability={stats?.availability} periodLabel={periodLabel} />

              <h2 className="pt-2 text-sm font-semibold text-foreground">Análisis comercial</h2>
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
                <PlanMixCard mix={commercial?.plan_mix} />
                <UpgradeCandidatesCard pressure={commercial?.pressure} periodLabel={periodLabel} />
              </div>
              <PeakHoursCard data={commercial?.peak_hours} periodLabel={periodLabel} />
              <InactiveClientsCard inactive={commercial?.inactive} periodLabel={periodLabel} />

              {/* Doughnut charts grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <DonutChart
                  percentage={activePercentage}
                  title="Distribución de Clientes"
                  label1="Activos"
                  val1={activeClients}
                  color1="#10b981"
                  label2="Suspendidos"
                  val2={inactiveClients}
                  color2="#f59e0b"
                  centerLabel={`${Math.round(activePercentage)}%`}
                  centerSublabel="Activos"
                />

                <DonutChart
                  percentage={rxBytesPct}
                  title="Tráfico Total"
                  label1="Descargado"
                  val1={formatBytes(totalRxBytes)}
                  color1="#3b82f6"
                  label2="Subido"
                  val2={formatBytes(totalTxBytes)}
                  color2="#a835f7"
                  centerLabel={formatBytes(totalBytes)}
                  centerSublabel="Total"
                />
              </div>

              {/* Top 10 Clientes Activos por Consumo */}
              <div className="glass-card p-5 border border-border/40 space-y-4 font-sans">
                <h3 className="text-sm font-semibold text-foreground border-b border-border/40 pb-2.5 flex items-center gap-2">
                  <Users className="w-4 h-4 text-brand-400" />
                  Tráfico en vivo por cliente (Top 10)
                </h3>

                {liveClients.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground space-y-1">
                    <p className="flex items-center justify-center gap-2 text-foreground">
                      {emptyRankingHint(trafficAccounting).waiting && <Loader2 className="w-4 h-4 animate-spin text-brand-400" />}
                      {emptyRankingHint(trafficAccounting).title}
                    </p>
                    <p>{emptyRankingHint(trafficAccounting).detail}</p>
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
                        {liveClients.slice(0, 10).map((lc: any) => (
                          <tr
                            key={lc.client_id}
                            onClick={() => navigate(`/clients/${lc.client_id}`)}
                            className="hover:bg-secondary/40 cursor-pointer transition-colors"
                          >
                            <td className="font-semibold text-sm text-foreground">
                              {lc.name}
                            </td>
                            <td className="font-mono text-xs text-cyan-400 font-bold">
                              {formatSpeed(lc.rx_rate)}
                            </td>
                            <td className="font-mono text-xs text-violet-400 font-bold">
                              {formatSpeed(lc.tx_rate)}
                            </td>
                            <td className="font-mono text-xs text-muted-foreground">
                              {formatBytes(lc.rx_bytes + lc.tx_bytes)}
                            </td>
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
