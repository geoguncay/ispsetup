/**
 * useMapSnapshot — Obtiene el snapshot completo de topología y expone mutaciones sincronizadas.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import type { LinkKind, NodeRef, NodeType, TopologySnapshot } from '../types'

export const SNAPSHOT_KEY = ['map-topology-snapshot']

export function useMapSnapshot(paused = false) {
  const qc = useQueryClient()

  const query = useQuery<TopologySnapshot>({
    queryKey: SNAPSHOT_KEY,
    queryFn: async () => (await api.get('/map/topology-snapshot')).data,
    refetchInterval: paused ? false : 20_000,
    staleTime: 10_000,
  })

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
      qc.invalidateQueries({ queryKey: ['map-access-points'] }),
      qc.invalidateQueries({ queryKey: ['map-links'] }),
      qc.invalidateQueries({ queryKey: ['access-points'] }),
    ])

  const createAp = useMutation({
    mutationFn: async (body: {
      name: string
      latitude: number
      longitude: number
      ip?: string | null
      frequency_mhz?: number | null
      channel_width_mhz?: number | null
      rotation_deg?: number
      beamwidth_deg?: number | null
      coverage_radius_m?: number | null
      antenna_height_m?: number | null
      connect_to?: NodeRef | null
    }) => (await api.post('/map/access-points', body)).data,
    onSuccess: refresh,
  })

  const createPtp = useMutation({
    mutationFn: async (body: {
      ap: { name: string; latitude: number; longitude: number; ip?: string | null; antenna_height_m?: number | null }
      station: { name: string; latitude: number; longitude: number; ip?: string | null; antenna_height_m?: number | null }
      frequency_mhz?: number | null
      channel_width_mhz?: number | null
      connect_to?: NodeRef | null
    }) => (await api.post('/map/ptp', body)).data,
    onSuccess: refresh,
  })

  const updateAp = useMutation({
    mutationFn: async ({
      id,
      ...body
    }: {
      id: string
      name?: string
      latitude?: number
      longitude?: number
      ip?: string | null
      frequency_mhz?: number | null
      channel_width_mhz?: number | null
      rotation_deg?: number
      beamwidth_deg?: number | null
      coverage_radius_m?: number | null
      antenna_height_m?: number | null
    }) => (await api.put(`/map/access-points/${id}`, body)).data,
    onSuccess: refresh,
  })

  const deleteAp = useMutation({
    mutationFn: async (id: string) => api.delete(`/map/access-points/${id}`),
    onSuccess: refresh,
  })

  const createLink = useMutation({
    mutationFn: async (body: {
      kind: LinkKind
      source_type: NodeType
      source_id: string
      target_type: NodeType
      target_id: string
      label?: string | null
    }) => (await api.post('/map/links', body)).data,
    onSuccess: refresh,
  })

  const updateLink = useMutation({
    mutationFn: async ({
      id,
      ...body
    }: {
      id: string
      kind?: LinkKind
      source_type?: NodeType
      source_id?: string
      target_type?: NodeType
      target_id?: string
      label?: string | null
    }) => (await api.put(`/map/links/${id}`, body)).data,
    onSuccess: refresh,
  })

  const deleteLink = useMutation({
    mutationFn: async (id: string) => api.delete(`/map/links/${id}`),
    onSuccess: refresh,
  })

  const moveLocation = useMutation({
    mutationFn: async ({
      type,
      id,
      latitude,
      longitude,
    }: {
      type: NodeType
      id: string
      latitude: number
      longitude: number
    }) => {
      if (type === 'ap') {
        await api.put(`/map/access-points/${id}`, { latitude, longitude })
      } else {
        await api.put(`/map/locations/${type}/${id}`, { latitude, longitude })
      }
    },
    onSuccess: refresh,
  })

  return {
    snapshot: query.data,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    refetch: query.refetch,
    createAp,
    createPtp,
    updateAp,
    deleteAp,
    createLink,
    updateLink,
    deleteLink,
    moveLocation,
  }
}
