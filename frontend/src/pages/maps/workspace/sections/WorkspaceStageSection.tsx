/**
 * Escenario principal: mapa geográfico y lienzo de topología.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { useCanvasTheme, useMapTheme } from '../../hooks/useCanvasTheme'
import type { FilteredTopology } from '../../utils/filterSnapshot'
import { GeoMapView, type GeoTool, type MovingNodeTarget } from '../../geo/GeoMapView'
import { TopologyCanvas } from '../../canvas/TopologyCanvas'
import type { SectorCoveragePatch } from '../../geo/SectorCoverageLayer'
import { type LinkKind, type MapFiltersState, type MapStyle, type NodeRef, type NodeType, type SelectionTarget, type ViewMode } from '../../types'
interface WorkspaceStageSectionProps {
  editing: boolean
  filtered: FilteredTopology
  filters: MapFiltersState
  presentation: boolean
  viewMode: ViewMode
  handleAutoLayout: () => void
  handleVisualFiltersChange: (next: MapFiltersState) => void
  mapStyle: MapStyle
  savedPositions: Record<string, { x: number; y: number }>
  canvasIsLight: boolean
  canvasTheme: ReturnType<typeof useCanvasTheme>['canvasTheme']
  setCanvasTheme: ReturnType<typeof useCanvasTheme>['setCanvasTheme']
  draftApPos: { lat: number; lng: number } | null
  draftStationPos: { lat: number; lng: number } | null
  filterFitKey: string
  focusTarget: { key: string; nonce: number } | null
  geoTool: GeoTool
  handleCreateLink: (source: NodeRef, target: NodeRef, kind: LinkKind) => void
  handleDeleteLink: (id: string) => void
  handleGeoMapClick: (lat: number, lng: number) => void
  handleQuickAddAp: (lat: number, lng: number) => void
  handleQuickAddPtp: (lat: number, lng: number) => void
  handleMoveLocation: (type: NodeType, id: string, latitude: number, longitude: number, onSettled?: () => void) => void
  handlePositionsChange: (next: Record<string, { x: number; y: number }>) => void
  handlePreviewApCoverage: (id: string, patch: SectorCoveragePatch) => void
  handleSelectTarget: (target: SelectionTarget) => void
  handleStartMoveNode: (type: NodeType, id: string, name: string) => void
  handleUpdateApCoverage: (id: string, patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null }, onSettled?: () => void) => void
  isAdmin: boolean
  layoutNonce: number
  liveCoverage: Record<string, SectorCoveragePatch>
  mapIsLight: boolean
  mapTheme: ReturnType<typeof useMapTheme>['mapTheme']
  setMapTheme: ReturnType<typeof useMapTheme>['setMapTheme']
  movingNode: MovingNodeTarget | null
  setMovingNode: Dispatch<SetStateAction<MovingNodeTarget | null>>
  selectedSiteCoord: [number, number] | null
  selection: SelectionTarget
  stageRef: RefObject<HTMLDivElement | null>
}

export function WorkspaceStageSection({ editing, filtered, filters, presentation, viewMode, handleAutoLayout, handleVisualFiltersChange, mapStyle, savedPositions, canvasIsLight, canvasTheme, setCanvasTheme, draftApPos, draftStationPos, filterFitKey, focusTarget, geoTool, handleCreateLink, handleDeleteLink, handleGeoMapClick, handleQuickAddAp, handleQuickAddPtp, handleMoveLocation, handlePositionsChange, handlePreviewApCoverage, handleSelectTarget, handleStartMoveNode, handleUpdateApCoverage, isAdmin, layoutNonce, liveCoverage, mapIsLight, mapTheme, setMapTheme, movingNode, setMovingNode, selectedSiteCoord, selection, stageRef }: WorkspaceStageSectionProps) {
  return (
    <>
        {/* Escenario principal (capturado por ExportModal) */}
        <div
          ref={stageRef}
          className={`h-full w-full ${
            viewMode === 'split' ? 'grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-border/70' : ''
          }`}
        >
          {(viewMode === 'map' || viewMode === 'split') && (
            <div className="relative h-full w-full min-h-0 min-w-0">
              {viewMode === 'split' && !presentation && (
                <div className="pointer-events-none absolute bottom-3 right-3 z-[450] rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground backdrop-blur-sm">
                  Mapa Geográfico
                </div>
              )}
              <GeoMapView
                filtered={filtered}
                filters={filters}
                onToggleInvertSectorPalette={() =>
                  handleVisualFiltersChange({
                    ...filters,
                    sectorInvertPalette: !filters.sectorInvertPalette,
                  })
                }
                mapStyle={mapStyle}
                mapTheme={mapTheme}
                onMapThemeChange={setMapTheme}
                isLight={mapIsLight}
                editing={editing}
                presentation={presentation}
                selection={selection}
                onSelect={handleSelectTarget}
                onMoveLocation={handleMoveLocation}
                onStartMoveNode={handleStartMoveNode}
                liveCoverage={liveCoverage}
                onPreviewApCoverage={handlePreviewApCoverage}
                onUpdateApCoverage={handleUpdateApCoverage}
                movingNode={movingNode}
                onCancelMoving={() => setMovingNode(null)}
                geoTool={geoTool}
                ptpDraftAp={draftApPos}
                ptpDraftStation={draftStationPos}
                onMapClick={handleGeoMapClick}
                onQuickAddAp={handleQuickAddAp}
                onQuickAddPtp={handleQuickAddPtp}
                focusTarget={focusTarget}
                filterFitKey={filterFitKey}
                fallbackFitPoint={selectedSiteCoord}
                isAdmin={isAdmin}
              />
            </div>
          )}

          {(viewMode === 'topology' || viewMode === 'split') && (
            <div className="relative h-full w-full min-h-0 min-w-0">
              {viewMode === 'split' && !presentation && (
                <div className="pointer-events-none absolute top-[68px] left-3 z-20 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground backdrop-blur-sm">
                  Lienzo de Topología
                </div>
              )}
              <TopologyCanvas
                filtered={filtered}
                filters={filters}
                canvasTheme={canvasTheme}
                isLight={canvasIsLight}
                onCanvasThemeChange={setCanvasTheme}
                editing={editing}
                presentation={presentation}
                selection={selection}
                onSelect={handleSelectTarget}
                savedPositions={savedPositions}
                onPositionsChange={handlePositionsChange}
                onCreateLink={handleCreateLink}
                onDeleteLink={handleDeleteLink}
                focusTarget={focusTarget}
                filterFitKey={filterFitKey}
                layoutNonce={layoutNonce}
                onRequestAutoLayout={handleAutoLayout}
              />
            </div>
          )}
        </div>
    </>
  )
}
