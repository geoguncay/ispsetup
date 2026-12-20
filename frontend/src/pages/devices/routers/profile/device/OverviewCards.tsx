import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Cpu, RefreshCw, Users } from 'lucide-react'
import api from '@/services/api'
import { formatMoney } from '@/pages/dashboard/format'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import type { RouterProfileTab } from '../types'
import type { CommercialStats, RouterResources, RouterStats } from '../statistics/statsTypes'

interface OverviewCardsProps {
  routerId: string
  router: any
  pollingPaused: boolean
  onSelectTab: (tab: RouterProfileTab) => void
}

function Card({ title, icon, children, onClick }: { title: string; icon: ReactNode; children: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {icon}{title}
      </div>
      <div className="mt-2 space-y-1">{children}</div>
    </>
  )
  return onClick ? (
    <button type="button" onClick={onClick} className="glass-card p-4 text-left transition-colors hover:bg-secondary/40">{body}</button>
  ) : (
    <div className="glass-card p-4">{body}</div>
  )
}

const Line = ({ label, value }: { label: string; value: ReactNode }) => (
  <p className="flex items-baseline justify-between gap-3 text-xs">
    <span className="text-muted-foreground">{label}</span>
    <span className="font-mono text-foreground">{value}</span>
  </p>
)

const percent = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${value}%`)

function availabilityColor(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'text-muted-foreground'
  if (value >= 99.5) return 'text-emerald-400'
  return value >= 95 ? 'text-amber-400' : 'text-red-400'
}

/** Cuatro vistazos del router: conexión, equipo, clientes y operaciones pendientes. */
export function OverviewCards({ routerId, router, pollingPaused, onSelectTab }: OverviewCardsProps) {
  const refetchInterval = pollingPaused ? false : 60_000

  const { data: stats } = useQuery<RouterStats>({
    queryKey: ['router-stats', routerId, '7d'],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats`, { params: { period: '7d' } })).data,
    refetchInterval,
  })
  const { data: resources } = useQuery<RouterResources>({
    queryKey: ['router-stats-resources', routerId, '24h'],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/resources`, { params: { period: '24h' } })).data,
    refetchInterval,
  })
  const { data: commercial } = useQuery<CommercialStats>({
    queryKey: ['router-stats-commercial', routerId, '7d'],
    queryFn: async () => (await api.get(`/routers/${routerId}/stats/commercial`, { params: { period: '7d' } })).data,
    refetchInterval: pollingPaused ? false : 120_000,
  })
  const { data: pending } = useQuery<{ pending_count: number; items: Array<{ status: string }> }>({
    queryKey: ['router-sync-pending', routerId],
    queryFn: async () => (await api.get(`/routers/${routerId}/sync-pending`)).data,
    refetchInterval,
  })

  const availability = stats?.availability
  const current = resources?.current
  const mix = commercial?.plan_mix
  const failed = pending?.items.filter((item) => item.status === 'failed').length ?? 0

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Card title="Conexión · 7 días" icon={<Activity className="h-3.5 w-3.5" />} onClick={() => onSelectTab('stats')}>
        <p className={`font-mono text-lg font-semibold ${availabilityColor(availability?.availability_pct)}`}>
          {percent(availability?.availability_pct)}
        </p>
        <Line label="Caídas" value={availability ? availability.outages : '—'} />
        <Line label="Tiempo caído" value={availability ? formatDuration(availability.down_seconds) : '—'} />
      </Card>

      <Card title="Equipo" icon={<Cpu className="h-3.5 w-3.5" />} onClick={() => onSelectTab('stats')}>
        <p className="truncate font-mono text-sm font-semibold text-foreground">{router.hw_model ?? 'Modelo sin identificar'}</p>
        <Line label="RouterOS" value={router.ros_version ?? '—'} />
        <Line label="CPU · Memoria" value={current ? `${percent(current.cpu_load)} · ${percent(current.memory_pct)}` : '—'} />
        <Line label="Temperatura" value={current?.temperature != null ? `${current.temperature} °C` : '—'} />
      </Card>

      <Card title="Clientes" icon={<Users className="h-3.5 w-3.5" />} onClick={() => onSelectTab('clients')}>
        <p className="font-mono text-lg font-semibold text-foreground">
          {mix ? mix.active_clients : '—'} <span className="text-xs font-normal text-muted-foreground">activos</span>
        </p>
        <Line label="Suspendidos" value={mix ? mix.suspended_clients : '—'} />
        <Line label="IP estática · PPPoE" value={mix ? `${mix.access.static} · ${mix.access.pppoe}` : '—'} />
        <Line label="Ingreso mensual" value={mix ? formatMoney(mix.monthly_revenue) : '—'} />
      </Card>

      <Card title="Sincronización" icon={<RefreshCw className="h-3.5 w-3.5" />}>
        <p className={`font-mono text-lg font-semibold ${!pending ? 'text-muted-foreground' : pending.pending_count > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
          {pending ? (pending.pending_count > 0 ? `${pending.pending_count} pendientes` : 'Al día') : '—'}
        </p>
        <Line label="Con error" value={pending ? failed : '—'} />
        <p className="text-[11px] text-muted-foreground">
          {pending && pending.pending_count > 0
            ? 'Se aplican solas cuando el router responde.'
            : 'No hay operaciones esperando al router.'}
        </p>
      </Card>
    </div>
  )
}
