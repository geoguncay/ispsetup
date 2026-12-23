/**
 * Modal de exportación PNG / SVG / PDF / KMZ.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ExportModal } from '../../components/ExportModal'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import type { FilteredTopology } from '../../utils/filterSnapshot'
import { type MapFiltersState, type MapViewItem, type ViewMode } from '../../types'
interface WorkspaceExportSectionProps {
  activeView: MapViewItem | null
  companyName: string
  filtered: FilteredTopology
  filters: MapFiltersState
  setExportModalOpen: Dispatch<SetStateAction<boolean>>
  snap: ReturnType<typeof useMapSnapshot>
  viewMode: ViewMode
  canvasIsLight: boolean
  mapIsLight: boolean
  stageRef: RefObject<HTMLDivElement | null>
  statsSummary: string
  exportModalOpen: boolean
}

export function WorkspaceExportSection({ activeView, companyName, filtered, filters, setExportModalOpen, snap, viewMode, canvasIsLight, mapIsLight, stageRef, statsSummary, exportModalOpen }: WorkspaceExportSectionProps) {
  return (
    <>
        {/* Modal de exportación PNG / SVG / PDF / KMZ */}
        <ExportModal
          open={exportModalOpen}
          onClose={() => setExportModalOpen(false)}
          stageRef={stageRef}
          companyName={companyName}
          defaultTitle={activeView ? activeView.name : `${companyName} — Topología de Red`}
          viewMode={viewMode}
          statsSummary={statsSummary}
          filtered={filtered}
          sites={
            filters.siteId
              ? (snap.snapshot?.sites ?? []).filter((s) => s.id === filters.siteId)
              : (snap.snapshot?.sites ?? [])
          }
          defaultIncludeSectors={filters.showSectors}
          backgroundColor={
            (viewMode === 'topology' && canvasIsLight) || (viewMode === 'map' && mapIsLight)
              ? '#f1f5f9'
              : '#070b14'
          }
        />
    </>
  )
}
