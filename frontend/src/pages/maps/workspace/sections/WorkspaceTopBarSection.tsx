/**
 * Barra superior NOC o HUD de presentación.
 */
import type { Dispatch, SetStateAction } from 'react'
import { TopCommandBar } from '../../components/TopCommandBar'
import { PresentationHud } from '../../components/PresentationHud'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import { useMapViews } from '../../hooks/useMapViews'
import type { FilteredTopology } from '../../utils/filterSnapshot'
import { type MapFiltersState, type MapViewItem, type MediumFilter, type NodeType, type ViewMode } from '../../types'
interface WorkspaceTopBarSectionProps {
  activeLayerCount: number
  activeView: MapViewItem | null
  applyView: (view: MapViewItem | null) => void
  cancelDrafts: () => void
  companyName: string
  editing: boolean
  setEditing: Dispatch<SetStateAction<boolean>>
  enterPresentation: () => void
  exitPresentation: () => void
  filtered: FilteredTopology
  filters: MapFiltersState
  setFilters: Dispatch<SetStateAction<MapFiltersState>>
  filtersOpen: boolean
  setFiltersOpen: Dispatch<SetStateAction<boolean>>
  handleFocusNode: (nodeType: NodeType, id: string) => void
  handleQuickSaveView: () => Promise<void>
  hasUnsavedLayout: boolean
  presentation: boolean
  setExportModalOpen: Dispatch<SetStateAction<boolean>>
  setViewMode: Dispatch<SetStateAction<ViewMode>>
  setViewsModalOpen: Dispatch<SetStateAction<boolean>>
  snap: ReturnType<typeof useMapSnapshot>
  viewMode: ViewMode
  viewsApi: ReturnType<typeof useMapViews>
  initialMedium: MediumFilter
}

export function WorkspaceTopBarSection({ activeLayerCount, activeView, applyView, cancelDrafts, companyName, editing, setEditing, enterPresentation, exitPresentation, filtered, filters, setFilters, filtersOpen, setFiltersOpen, handleFocusNode, handleQuickSaveView, hasUnsavedLayout, presentation, setExportModalOpen, setViewMode, setViewsModalOpen, snap, viewMode, viewsApi, initialMedium }: WorkspaceTopBarSectionProps) {
  return (
    <>
        {/* Barra superior NOC o HUD de Presentación */}
        {presentation ? (
          <PresentationHud
            companyName={companyName}
            activeView={activeView}
            views={viewsApi.views}
            viewMode={viewMode}
            filtered={filtered}
            generatedAt={snap.snapshot?.generated_at}
            onSelectView={applyView}
            onViewModeChange={setViewMode}
            onExit={exitPresentation}
          />
        ) : (
          <TopCommandBar
            snapshot={snap.snapshot}
            filtered={filtered}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            views={viewsApi.views}
            activeView={activeView}
            hasUnsavedLayout={hasUnsavedLayout}
            onSelectView={applyView}
            onQuickSaveView={handleQuickSaveView}
            onOpenViewsModal={() => setViewsModalOpen(true)}
            onOpenExportModal={() => setExportModalOpen(true)}
            onEnterPresentation={enterPresentation}
            filters={filters}
            onFiltersChange={setFilters}
            hideMediumFilter={initialMedium !== 'all'}
            defaultMedium={initialMedium}
            filtersOpen={filtersOpen}
            onToggleFilters={() => {
              setFiltersOpen((v) => {
                return !v
              })
            }}
            activeLayerCount={activeLayerCount}
            editing={editing}
            onToggleEditing={() => {
              setEditing((e) => {
                if (e) cancelDrafts()
                return !e
              })
            }}
            fetching={snap.isFetching}
            onRefresh={() => snap.refetch()}
            onFocusNode={handleFocusNode}
          />
        )}
    </>
  )
}
