/**
 * Modales de alta y edición de AP y PtP.
 */
import type { Dispatch, SetStateAction } from 'react'
import { type GeoTool } from '../../geo/GeoMapView'
import { type SnapshotAccessPoint } from '../../types'
import { MapApEditDialog } from '../MapApEditDialog'
import { MapNewDeviceDialog } from '../MapNewDeviceDialog'
interface WorkspaceApModalsSectionProps {
  cancelDrafts: () => void
  draftApPos: { lat: number; lng: number } | null
  draftStationPos: { lat: number; lng: number } | null
  geoTool: GeoTool
  handleDeleteAp: (ap: SnapshotAccessPoint) => void
  setEditingAp: Dispatch<SetStateAction<SnapshotAccessPoint | null>>
  editingAp: SnapshotAccessPoint | null
}

export function WorkspaceApModalsSection({ cancelDrafts, draftApPos, draftStationPos, geoTool, handleDeleteAp, setEditingAp, editingAp }: WorkspaceApModalsSectionProps) {
  return (
    <>
        {/* Alta desde el clic derecho del mapa: formularios de Dispositivos */}
        {geoTool === 'add-ap' && draftApPos && (
          <MapNewDeviceDialog kind="ap" location={draftApPos} onClose={cancelDrafts} />
        )}
        {/* PtP: el formulario aparece cuando ya se eligió el extremo B en el mapa */}
        {geoTool === 'add-ptp' && draftApPos && draftStationPos && (
          <MapNewDeviceDialog kind="ptp" location={draftApPos} stationLocation={draftStationPos} onClose={cancelDrafts} />
        )}

        {editingAp && (
          <MapApEditDialog
            key={editingAp.id}
            apId={editingAp.id}
            onClose={() => setEditingAp(null)}
            onDelete={() => handleDeleteAp(editingAp)}
          />
        )}
    </>
  )
}
