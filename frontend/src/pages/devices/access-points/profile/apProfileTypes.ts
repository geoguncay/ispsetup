/**
 * Tipos del perfil de AP: pestañas y tipos de las mutaciones usadas por las secciones.
 */
import type { UseMutationResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { deleteAccessPoint, linkAllMatchingStations, linkStationClient, pollAccessPoint } from '@/services/accessPoints'

export type ApTab = 'info' | 'stations' | 'stats' | 'history'

export interface ApTabItem {
  id: ApTab
  label: string
  icon: React.ComponentType<{ className?: string }>
  badge?: number
}

export interface LinkFeedback {
  type: 'success' | 'error'
  text: string
}

export type PollMutation = UseMutationResult<Awaited<ReturnType<typeof pollAccessPoint>>, unknown, void, unknown>
export type LinkOneMutation = UseMutationResult<
  Awaited<ReturnType<typeof linkStationClient>>,
  unknown,
  { clientId: string; clientName: string; stationIp: string },
  unknown
>
export type LinkAllMutation = UseMutationResult<Awaited<ReturnType<typeof linkAllMatchingStations>>, unknown, void, unknown>
export type DeactivateMutation = UseMutationResult<Awaited<ReturnType<typeof deleteAccessPoint>>, unknown, void, unknown>
export type ReactNodeAlias = ReactNode
