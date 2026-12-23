/**
 * Panel flotante de filtros y capas.
 */
import type { ComponentProps, Dispatch, SetStateAction } from 'react'
import { FiltersPanel } from '../../components/FiltersPanel'
import { type MapFiltersState, type MapStyle, type ViewMode } from '../../types'
interface WorkspaceFiltersSectionProps {
  filters: MapFiltersState
  filtersOpen: boolean
  setFiltersOpen: Dispatch<SetStateAction<boolean>>
  presentation: boolean
  viewMode: ViewMode
  counts: ComponentProps<typeof FiltersPanel>['counts']
  handleAutoLayout: () => void
  handleMapStyleChange: (nextStyle: MapStyle) => void
  handleVisualFiltersChange: (next: MapFiltersState) => void
  layerDevices: ComponentProps<typeof FiltersPanel>['layerDevices']
  mapStyle: MapStyle
  savedPositions: Record<string, { x: number; y: number }>
}

export function WorkspaceFiltersSection({ filters, filtersOpen, setFiltersOpen, presentation, viewMode, counts, handleAutoLayout, handleMapStyleChange, handleVisualFiltersChange, layerDevices, mapStyle, savedPositions }: WorkspaceFiltersSectionProps) {
  return (
    <>
        {/* Panel flotante de filtros y capas */}
        {!presentation && (
          <FiltersPanel
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            filters={filters}
            onChange={handleVisualFiltersChange}
            mapStyle={mapStyle}
            onMapStyleChange={handleMapStyleChange}
            viewMode={viewMode}
            counts={counts}
            layerDevices={layerDevices}
            onAutoLayout={handleAutoLayout}
            hasCustomPositions={Object.keys(savedPositions).length > 0}
          />
        )}
    </>
  )
}
