/**
 * Modal de vistas y presentaciones guardadas.
 */
import type { Dispatch, SetStateAction } from 'react'
import { ViewsModal } from '../../components/ViewsModal'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import { useMapViews, type MapViewPayload } from '../../hooks/useMapViews'
import { type MapFiltersState, type MapStyle, type MapViewItem, type ViewMode } from '../../types'
interface WorkspaceViewsModalSectionProps {
  activeView: MapViewItem | null
  applyView: (view: MapViewItem | null) => void
  filters: MapFiltersState
  setViewsModalOpen: Dispatch<SetStateAction<boolean>>
  snap: ReturnType<typeof useMapSnapshot>
  viewMode: ViewMode
  viewsApi: ReturnType<typeof useMapViews>
  mapStyle: MapStyle
  savedPositions: Record<string, { x: number; y: number }>
  setActiveView: Dispatch<SetStateAction<MapViewItem | null>>
  showToast: (kind: 'ok' | 'err', text: string) => void
  viewsModalOpen: boolean
}

export function WorkspaceViewsModalSection({ activeView, applyView, filters, setViewsModalOpen, snap, viewMode, viewsApi, mapStyle, savedPositions, setActiveView, showToast, viewsModalOpen }: WorkspaceViewsModalSectionProps) {
  return (
    <>
        {/* Modal de vistas y presentaciones */}
        <ViewsModal
          open={viewsModalOpen}
          onClose={() => setViewsModalOpen(false)}
          views={viewsApi.views}
          activeView={activeView}
          snapshot={snap.snapshot}
          currentMode={viewMode}
          currentMapStyle={mapStyle}
          currentFilters={filters}
          currentPositions={savedPositions}
          saving={viewsApi.createView.isPending || viewsApi.updateView.isPending || viewsApi.deleteView.isPending}
          onLoadView={applyView}
          onCreateView={async (payload: MapViewPayload) => {
            const created = await viewsApi.createView.mutateAsync(payload)
            applyView(created)
            showToast('ok', `Vista "${created.name}" guardada`)
          }}
          onUpdateView={async (id, payload) => {
            const updated = await viewsApi.updateView.mutateAsync({ id, ...payload })
            if (activeView?.id === id) setActiveView(updated)
            showToast('ok', 'Vista actualizada')
          }}
          onDeleteView={async (id) => {
            await viewsApi.deleteView.mutateAsync(id)
            if (activeView?.id === id) applyView(null)
            showToast('ok', 'Vista eliminada')
          }}
        />
    </>
  )
}
