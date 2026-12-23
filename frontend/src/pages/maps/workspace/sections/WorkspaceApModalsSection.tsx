/**
 * Modales de alta y edición de AP y PtP.
 */
import type { ComponentProps, Dispatch, SetStateAction } from 'react'
import { ApFormModal, PtpFormModal, type ApFormValues, type PtpFormValues } from '../../radio/RadioNodeModals'
import { useMapSnapshot } from '../../hooks/useMapSnapshot'
import { type GeoTool } from '../../geo/GeoMapView'
import { type SnapshotAccessPoint } from '../../types'
interface WorkspaceApModalsSectionProps {
  cancelDrafts: () => void
  snap: ReturnType<typeof useMapSnapshot>
  draftApPos: { lat: number; lng: number } | null
  draftStationPos: { lat: number; lng: number } | null
  geoTool: GeoTool
  handleDeleteAp: (ap: SnapshotAccessPoint) => void
  setEditingAp: Dispatch<SetStateAction<SnapshotAccessPoint | null>>
  editingAp: SnapshotAccessPoint | null
  modalAps: ComponentProps<typeof ApFormModal>['accessPoints']
  modalRouters: ComponentProps<typeof ApFormModal>['routers']
  modalError: string | null
  setModalError: Dispatch<SetStateAction<string | null>>
  handleSaveEditAp: (v: ApFormValues) => void
  handleSaveNewAp: (v: ApFormValues) => void
  handleSaveNewPtp: (v: PtpFormValues) => void
}

export function WorkspaceApModalsSection({ cancelDrafts, snap, draftApPos, draftStationPos, geoTool, handleDeleteAp, setEditingAp, editingAp, modalAps, modalRouters, modalError, setModalError, handleSaveEditAp, handleSaveNewAp, handleSaveNewPtp }: WorkspaceApModalsSectionProps) {
  return (
    <>
        {/* Modales de alta/edición AP y PtP */}
        {geoTool === 'add-ap' && draftApPos && (
          <ApFormModal
            pos={draftApPos}
            routers={modalRouters}
            accessPoints={modalAps}
            saving={snap.createAp.isPending}
            error={modalError}
            onClose={cancelDrafts}
            onSave={handleSaveNewAp}
          />
        )}

        {geoTool === 'add-ptp' && draftApPos && draftStationPos && (
          <PtpFormModal
            apPos={draftApPos}
            stationPos={draftStationPos}
            routers={modalRouters}
            accessPoints={modalAps}
            saving={snap.createPtp.isPending}
            error={modalError}
            onClose={cancelDrafts}
            onSave={handleSaveNewPtp}
          />
        )}

        {editingAp && (
          <ApFormModal
            key={editingAp.id}
            pos={{ lat: editingAp.latitude ?? 0, lng: editingAp.longitude ?? 0 }}
            initial={{
              name: editingAp.name,
              ip: editingAp.ip,
              frequency_mhz: editingAp.frequency_mhz,
              channel_width_mhz: editingAp.channel_width_mhz,
              rotation_deg: editingAp.rotation_deg,
              antenna_height_m: editingAp.antenna_height_m,
            }}
            excludeApIds={[editingAp.id]}
            routers={modalRouters}
            accessPoints={modalAps}
            saving={snap.updateAp.isPending || snap.deleteAp.isPending}
            error={modalError}
            onClose={() => {
              setEditingAp(null)
              setModalError(null)
            }}
            onSave={handleSaveEditAp}
            onDelete={() => handleDeleteAp(editingAp)}
          />
        )}
    </>
  )
}
