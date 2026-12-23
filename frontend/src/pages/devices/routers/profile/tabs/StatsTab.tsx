import type { RouterRead } from '@/types/api'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import type { Client } from '../types'
import { PERIOD_OPTIONS, type CommercialStats, type RouterResources, type RouterStats, type StatsPeriod } from '../statistics/statsTypes'
import { ResourcesCard } from '../statistics/ResourcesCard'
import { PlanMixCard } from '../statistics/PlanMixCard'
import { UpgradeCandidatesCard } from '../statistics/UpgradeCandidatesCard'
import { InactiveClientsCard } from '../statistics/InactiveClientsCard'
import { HealthSummaryCards } from '../statistics/SummaryCards'
import { RouterOutagesCard } from '../statistics/RouterOutagesCard'

interface StatsTabProps {
  routerId: string | undefined
  router: RouterRead
  allClients: Client[]
  pollingPaused: boolean
}

/** Pestaña Estadísticas: salud del router, recursos y análisis comercial de la base de clientes. */
export function StatsTab({ routerId, router, allClients, pollingPaused }: StatsTabProps) {
  const [period, setPeriod] = useState<StatsPeriod>('24h')
  const periodLabel = PERIOD_OPTIONS.find((option) => option.id === period)?.label ?? ''

  const { data: stats } = useQuery<RouterStats>({
    queryKey: ['router-stats', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
  })
  const { data: resources } = useQuery<RouterResources>({
    queryKey: ['router-stats-resources', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/resources`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 10_000, // el backend muestrea bajo demanda
  })
  const { data: commercial } = useQuery<CommercialStats>({
    queryKey: ['router-stats-commercial', routerId, period],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/commercial`, { params: { period } })).data,
    refetchInterval: pollingPaused ? false : 120_000,
  })

  const activeClients = allClients.filter((c) => c.active).length
  const totalClients = allClients.length
  const activePercentage = totalClients > 0 ? (activeClients / totalClients) * 100 : 0

  return (
    <div className="space-y-6">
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

      <HealthSummaryCards
        total={totalClients}
        active={activeClients}
        percentage={activePercentage}
        uptime={router?.uptime}
        availability={stats?.availability}
        periodLabel={periodLabel}
      />

      <ResourcesCard data={resources} period={period} />

      <RouterOutagesCard availability={stats?.availability} periodLabel={periodLabel} />

      <h2 className="pt-2 text-sm font-semibold text-foreground">Análisis comercial</h2>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <PlanMixCard mix={commercial?.plan_mix} />
        <UpgradeCandidatesCard pressure={commercial?.pressure} periodLabel={periodLabel} />
      </div>
      <InactiveClientsCard inactive={commercial?.inactive} periodLabel={periodLabel} />
    </div>
  )
}
