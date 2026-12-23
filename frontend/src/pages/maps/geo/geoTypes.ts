/**
* Tipos compartidos de la vista geográfica (props y herramientas).
*/
import type { groupNearbyInfra } from './infraGrouping'
import type { SectorCoveragePatch } from './SectorCoverageLayer'
import type { MovingNodeTarget } from './GeoMapControls'
import type { CanvasTheme, MapFiltersState, MapStyle, NodeType, SelectionTarget } from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

export type GeoTool = 'select' | 'add-ap' | 'add-ptp'

/** Agrupación de infraestructura cercana (resultado de groupNearbyInfra). */
export type InfraGrouping = ReturnType<typeof groupNearbyInfra>
/** Torre o grupo colocalizado de equipos. */
export type InfraCluster = NonNullable<ReturnType<InfraGrouping['clusterById']['get']>>

export interface GeoMapViewProps {
  filtered: FilteredTopology
  filters: MapFiltersState
  onToggleInvertSectorPalette?: () => void
  mapStyle: MapStyle
  mapTheme: CanvasTheme
  onMapThemeChange: (t: CanvasTheme) => void
  isLight: boolean
  editing: boolean
  presentation: boolean
  selection: SelectionTarget
  onSelect: (target: SelectionTarget) => void
  onMoveLocation: (type: NodeType, id: string, lat: number, lng: number, onSettled?: () => void) => void
  onStartMoveNode: (type: NodeType, id: string, name: string) => void
  liveCoverage: Record<string, SectorCoveragePatch>
  onPreviewApCoverage: (id: string, patch: SectorCoveragePatch) => void
  onUpdateApCoverage: (id: string, patch: SectorCoveragePatch, onSettled?: () => void) => void
  movingNode: MovingNodeTarget | null
  onCancelMoving: () => void
  geoTool: GeoTool
  ptpDraftAp: { lat: number; lng: number } | null
  ptpDraftStation: { lat: number; lng: number } | null
  onMapClick: (lat: number, lng: number) => void
  onQuickAddAp: (lat: number, lng: number) => void
  onQuickAddPtp: (lat: number, lng: number) => void
  focusTarget: { key: string; nonce: number } | null
  filterFitKey: string
  fallbackFitPoint?: [number, number] | null
  mapContainerRef?: React.RefObject<HTMLDivElement | null>
  isAdmin: boolean
}
