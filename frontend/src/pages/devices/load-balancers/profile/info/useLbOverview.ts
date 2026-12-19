import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'

export interface LbDownstreamRouter {
  id: string
  name: string
  ip: string
  lan_ip?: string | null
  access_type?: string | null
  link_info?: {
    lan_interface: string | null
    lan_name: string | null
    lan_network: string | null
    child_ip: string | null
    child_interface: string | null
  } | null
  status: string | null
  clients: number
  static: number
  pppoe: number
}

export type LbOverviewPeriod = '1h' | '24h' | '7d' | '30d'

export interface LbDeviceOutage {
  started_at: string
  ended_at: string | null
  duration_seconds: number
  ongoing: boolean
}

export interface LbOverview {
  period: string
  availability: {
    availability_pct: number | null
    outages: number
    down_seconds: number
    observed_seconds: number
    recent_outages?: LbDeviceOutage[]
  }
  routers: LbDownstreamRouter[]
  clients_total: number
}

/** Disponibilidad del balanceador y routers que cuelgan de él. */
export function useLbOverview(id: string | undefined, pollingPaused: boolean, period: LbOverviewPeriod = '7d') {
  return useQuery<LbOverview>({
    queryKey: ['load-balancer-overview', id, period],
    queryFn: async () => (await api.get(`/load-balancers/${id}/overview`, { params: { period } })).data,
    enabled: Boolean(id),
    refetchInterval: pollingPaused ? false : 60_000,
  })
}
