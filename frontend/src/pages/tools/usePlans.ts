/** Planes de internet para las herramientas que permiten cargar sus valores. */
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'

export interface PlanLite {
  id: string
  name: string
  speed_down_kbps?: number
  speed_up_kbps?: number
  speed_down_mbps: number
  speed_up_mbps: number
  burst_limit_down_kbps?: number | null
  burst_limit_up_kbps?: number | null
  burst_threshold_down_kbps?: number | null
  burst_threshold_up_kbps?: number | null
  burst_time_seconds?: number | null
  active_clients?: number
  suspended_clients?: number
}

export function usePlans() {
  return useQuery({
    queryKey: ['plans'],
    queryFn: async () => (await api.get<PlanLite[]>('/plans')).data,
  })
}

export const planDownKbps = (p: PlanLite) => p.speed_down_kbps || p.speed_down_mbps * 1000
export const planUpKbps = (p: PlanLite) => p.speed_up_kbps || p.speed_up_mbps * 1000

export const planHasBurst = (p: PlanLite) =>
  Boolean(p.burst_limit_down_kbps && p.burst_limit_up_kbps && p.burst_threshold_down_kbps && p.burst_threshold_up_kbps && p.burst_time_seconds)
