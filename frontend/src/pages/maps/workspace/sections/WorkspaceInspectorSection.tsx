/**
 * Inspector lateral derecho del equipo o enlace seleccionado.
 */
import type { Dispatch, SetStateAction } from 'react'
import { InspectorPanel } from '../../components/InspectorPanel'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import type { buildRfProfileData } from '../../utils/rfProfileData'
import { type MovingNodeTarget } from '../../geo/GeoMapView'
import type { SectorCoveragePatch } from '../../geo/SectorCoverageLayer'
import { makeNodeKey, type LinkKind, type NodeType, type SelectionTarget, type SnapshotAccessPoint, type SnapshotLink, type ViewMode } from '../../types'
interface WorkspaceInspectorSectionProps {
  editing: boolean
  filtersOpen: boolean
  handleFocusNode: (nodeType: NodeType, id: string) => void
  presentation: boolean
  setViewMode: Dispatch<SetStateAction<ViewMode>>
  snap: ReturnType<typeof useMapSnapshot>
  viewMode: ViewMode
  handleDeleteLink: (id: string) => void
  handlePreviewApCoverage: (id: string, patch: SectorCoveragePatch) => void
  handleStartMoveNode: (type: NodeType, id: string, name: string) => void
  handleUpdateApCoverage: (id: string, patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null }, onSettled?: () => void) => void
  isAdmin: boolean
  liveCoverage: Record<string, SectorCoveragePatch>
  movingNode: MovingNodeTarget | null
  selection: SelectionTarget
  setSelection: Dispatch<SetStateAction<SelectionTarget>>
  handleDeleteAp: (ap: SnapshotAccessPoint) => void
  handleMaterializeLink: (link: SnapshotLink) => void
  handleUpdateLink: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  rfProfileData: ReturnType<typeof buildRfProfileData>
  setEditingAp: Dispatch<SetStateAction<SnapshotAccessPoint | null>>
  setRfDockDismissedKey: Dispatch<SetStateAction<string | null>>
  setRfDockForcedKey: Dispatch<SetStateAction<string | null>>
  showRfDock: boolean
}

export function WorkspaceInspectorSection({ editing, filtersOpen, handleFocusNode, presentation, setViewMode, snap, viewMode, handleDeleteLink, handlePreviewApCoverage, handleStartMoveNode, handleUpdateApCoverage, isAdmin, liveCoverage, movingNode, selection, setSelection, handleDeleteAp, handleMaterializeLink, handleUpdateLink, rfProfileData, setEditingAp, setRfDockDismissedKey, setRfDockForcedKey, showRfDock }: WorkspaceInspectorSectionProps) {
  return (
    <>
        {/* Inspector lateral derecho (en móvil: bottom sheet; oculto si Capas está abierto) */}
        {!presentation && !showRfDock && !filtersOpen && (
          <InspectorPanel
            selection={selection}
            snapshot={snap.snapshot}
            editing={editing}
            onClose={() => setSelection(null)}
            onFocusNode={handleFocusNode}
            liveCoverage={liveCoverage}
            onPreviewApCoverage={handlePreviewApCoverage}
            onUpdateApCoverage={handleUpdateApCoverage}
            onEditAp={(ap) => setEditingAp(ap)}
            onDeleteAp={handleDeleteAp}
            onUpdateLink={handleUpdateLink}
            onDeleteLink={handleDeleteLink}
            onMaterializeLink={handleMaterializeLink}
            canOpenRfProfile={Boolean(rfProfileData)}
            movingNodeKey={movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null}
            isAdmin={isAdmin}
            onStartMoveNode={handleStartMoveNode}
            onOpenRfProfile={() => {
              if (!rfProfileData) return
              setRfDockDismissedKey(null)
              setRfDockForcedKey(rfProfileData.selectionKey)
              if (viewMode === 'topology') setViewMode('split')
            }}
            saving={
              snap.updateAp.isPending ||
              snap.deleteAp.isPending ||
              snap.createLink.isPending ||
              snap.updateLink.isPending ||
              snap.deleteLink.isPending
            }
          />
        )}
    </>
  )
}
