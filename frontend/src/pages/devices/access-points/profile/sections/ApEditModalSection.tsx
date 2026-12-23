/**
 * Modal de edición y diálogo de desactivación del AP.
 */
import { Dispatch, SetStateAction } from 'react'
import { QueryClient } from '@tanstack/react-query'
import { type AccessPointDevice, type AccessPointDeviceDetail } from '@/services/accessPoints'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'
import { ApDeviceFormDialog } from '../../ApDeviceFormDialog'
import type { DeactivateMutation } from '../apProfileTypes'
interface ApEditModalSectionProps {
  ap: AccessPointDeviceDetail
  allAps: AccessPointDevice[]
  confirmDeactivate: boolean
  setConfirmDeactivate: Dispatch<SetStateAction<boolean>>
  deactivateMutation: DeactivateMutation
  editOpen: boolean
  setEditOpen: Dispatch<SetStateAction<boolean>>
  isAdmin: boolean
  queryClient: QueryClient
  id: string | undefined
}

export function ApEditModalSection({ ap, allAps, confirmDeactivate, setConfirmDeactivate, deactivateMutation, editOpen, setEditOpen, isAdmin, queryClient, id }: ApEditModalSectionProps) {
  return (
    <>
      {/* ── Modal editar ── */}
      <ApDeviceFormDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        ap={ap}
        allAps={allAps}
        canDelete={isAdmin}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['access-point', id] })
          queryClient.invalidateQueries({ queryKey: ['ap-history', id] })
          setEditOpen(false)
        }}
        onDelete={() => {
          setEditOpen(false)
          setConfirmDeactivate(true)
        }}
      />

      <DeactivateDeviceDialog
        open={confirmDeactivate}
        kind="AP"
        isPending={deactivateMutation.isPending}
        onCancel={() => setConfirmDeactivate(false)}
        onConfirm={() => deactivateMutation.mutate()}
      />
    </>
  )
}
