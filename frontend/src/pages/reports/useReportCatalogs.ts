/**
 * Catálogos de sitios, routers y planes para los filtros de reportes.
 */
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
// ── Catálogos para filtros (Sitios, Routers, Planes) ─────────────────────────
export interface CatalogOption {
  id: string
  name: string
  site_id?: string | null
}

export function useReportCatalogs() {
  const { data: sites = [] } = useQuery<CatalogOption[]>({
    queryKey: ['sites'],
    queryFn: async () => (await api.get('/sites')).data,
    staleTime: 5 * 60_000,
  })
  const { data: routers = [] } = useQuery<CatalogOption[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
    staleTime: 5 * 60_000,
  })
  const { data: plans = [] } = useQuery<CatalogOption[]>({
    queryKey: ['plans'],
    queryFn: async () => (await api.get('/plans')).data,
    staleTime: 5 * 60_000,
  })
  return { sites, routers, plans }
}
