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

export interface LbOverview {
  period: string
  availability: {
    availability_pct: number | null
    outages: number
    down_seconds: number
    observed_seconds: number
  }
  routers: LbDownstreamRouter[]
  clients_total: number
}

/** Disponibilidad del balanceador y routers que cuelgan de él. */
export function useLbOverview(id: string, pollingPaused: boolean) {
  return useQuery<LbOverview>({
    queryKey: ['load-balancer-overview', id],
    queryFn: async () => (await api.get(`/load-balancers/${id}/overview`, { params: { period: '7d' } })).data,
    refetchInterval: pollingPaused ? false : 60_000,
  })
}
