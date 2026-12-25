/**
 * Tipos del panel de perfil RF (endpoints, acciones del enlace y perfil calculado).
 */
import type { NodeType, SnapshotLink } from '../../types'
import type { estimateLinkCapacityMbps } from '../../geo/rfPhysics'
export interface RfEndpoint {
  id: string
  nodeType: NodeType
  nodeId: string
  name: string
  lat: number
  lng: number
  kindLabel: string
  ip?: string | null
  frequencyMhz?: number | null
  channelWidthMhz?: number | null
  antennaHeightM?: number | null
  signalDbm?: number | null
  noiseDbm?: number | null
  ccq?: number | null
  rxBps?: number | null
  txBps?: number | null
}

export interface RfDockProps {
  source: RfEndpoint
  targets: RfEndpoint[]
  link?: SnapshotLink | null
  initialTargetId?: string
  saving?: boolean
  onFocusNode?: (type: NodeType, id: string) => void
  movingNodeKey?: string | null
  onStartMoveNode?: (type: NodeType, id: string, name: string) => void
  onDeleteLink?: (id: string) => void
  onBackToInspector?: () => void
  onClose: () => void
}

export interface DockProfilePoint {
  t: number
  distM: number
  terrain: number
  los: number
  r1: number
  r60: number
}

export interface DockProfile {
  pts: DockProfilePoint[]
  minElev: number
  maxElev: number
  startGround: number
  endGround: number
  startAnt: number
  endAnt: number
  tiltAB: number
  tiltBA: number
  minClearanceRatio: number
  losBlocked: boolean
  fresnelWarn: boolean
  signalA: number
  signalB: number
  cap: ReturnType<typeof estimateLinkCapacityMbps>
}
