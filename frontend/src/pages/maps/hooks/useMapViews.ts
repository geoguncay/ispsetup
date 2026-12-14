/**
 * useMapViews — Gestión CRUD de vistas y presentaciones guardadas.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import type { MapFiltersState, MapStyle, MapViewItem, MapViewportState, ViewMode } from '../types'

export const MAP_VIEWS_KEY = ['map-views']

export interface MapViewPayload {
  name: string
  description?: string | null
  is_default?: boolean
  view_mode?: ViewMode
  map_style?: MapStyle
  filters?: Partial<MapFiltersState> | null
  viewport?: MapViewportState | null
  node_positions?: Record<string, { x: number; y: number }> | null
  included_nodes?: string[] | null
  annotations?: Record<string, unknown>[] | null
}

export function useMapViews() {
  const qc = useQueryClient()

  const query = useQuery<MapViewItem[]>({
    queryKey: MAP_VIEWS_KEY,
    queryFn: async () => (await api.get('/map/views')).data,
    staleTime: 60_000,
  })

  const refresh = () => qc.invalidateQueries({ queryKey: MAP_VIEWS_KEY })

  const createView = useMutation<MapViewItem, unknown, MapViewPayload>({
    mutationFn: async (body) => (await api.post('/map/views', body)).data,
    onSuccess: refresh,
  })

  const updateView = useMutation<MapViewItem, unknown, { id: string } & Partial<MapViewPayload>>({
    mutationFn: async ({ id, ...body }) => (await api.put(`/map/views/${id}`, body)).data,
    onSuccess: refresh,
  })

  const deleteView = useMutation<void, unknown, string>({
    mutationFn: async (id) => {
      await api.delete(`/map/views/${id}`)
    },
    onSuccess: refresh,
  })

  return {
    views: query.data ?? [],
    isLoading: query.isLoading,
    createView,
    updateView,
    deleteView,
  }
}
