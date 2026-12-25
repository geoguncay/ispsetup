/**
 * Ventana de perfil RF, elevación y propiedades del enlace.
 */
import type { Dispatch, SetStateAction } from 'react'
import { RfLinkProfileDock } from '../../components/RfLinkProfileDock'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import type { buildRfProfileData } from '../../utils/rfProfileData'
import { type MovingNodeTarget } from '../../geo/GeoMapView'
import { makeNodeKey, type NodeType, type SelectionTarget } from '../../types'
interface WorkspaceRfDockSectionProps {
  handleFocusNode: (nodeType: NodeType, id: string) => void
  snap: ReturnType<typeof useMapSnapshot>
  handleDeleteLink: (id: string) => void
  handleStartMoveNode: (type: NodeType, id: string, name: string) => void
  movingNode: MovingNodeTarget | null
  setSelection: Dispatch<SetStateAction<SelectionTarget>>
  rfProfileData: ReturnType<typeof buildRfProfileData>
  setRfDockDismissedKey: Dispatch<SetStateAction<string | null>>
  setRfDockForcedKey: Dispatch<SetStateAction<string | null>>
  showRfDock: boolean
}

export function WorkspaceRfDockSection({ handleFocusNode, snap, handleDeleteLink, handleStartMoveNode, movingNode, setSelection, rfProfileData, setRfDockDismissedKey, setRfDockForcedKey, showRfDock }: WorkspaceRfDockSectionProps) {
  return (
    <>
        {/* Ventana unificada de Perfil RF, Elevación, Zona de Fresnel y propiedades del enlace */}
        {showRfDock && rfProfileData && (
          <RfLinkProfileDock
            source={rfProfileData.source}
            targets={rfProfileData.targets}
            link={rfProfileData.link}
            saving={snap.updateLink.isPending || snap.deleteLink.isPending || snap.createLink.isPending}
            onFocusNode={handleFocusNode}
            movingNodeKey={movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null}
            onStartMoveNode={handleStartMoveNode}
            onDeleteLink={handleDeleteLink}
            onBackToInspector={
              rfProfileData.fromNode
                ? () => {
                    setRfDockForcedKey(null)
                    setRfDockDismissedKey(rfProfileData.selectionKey)
                  }
                : undefined
            }
            onClose={() => {
              setRfDockForcedKey(null)
              if (rfProfileData.fromNode) {
                setRfDockDismissedKey(rfProfileData.selectionKey)
              } else {
                setSelection(null)
              }
            }}
          />
        )}
    </>
  )
}
