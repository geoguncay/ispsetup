/**
 * Confirmación de eliminación de plan.
 */
import { Dispatch, SetStateAction } from 'react'
import { UseMutationResult } from '@tanstack/react-query'
import { ConfirmDelete } from '../../shared'
interface PlansDeleteSectionProps {
  confirmDelete: string | null
  deleteErrorMessage: string | null
  deleteMutation: UseMutationResult<void, unknown, string>
  setConfirmDelete: Dispatch<SetStateAction<string | null>>
  setDeleteErrorMessage: Dispatch<SetStateAction<string | null>>
}

export function PlansDeleteSection({ confirmDelete, deleteErrorMessage, deleteMutation, setConfirmDelete, setDeleteErrorMessage }: PlansDeleteSectionProps) {
  return (
    <>
      {confirmDelete && (
        <ConfirmDelete
          title="¿Eliminar plan?"
          message="Esta acción no se puede deshacer. Solo se puede eliminar si no está asignado a clientes activos o suspendidos. Si ya no lo ofreces, márcalo como descontinuado."
          error={deleteErrorMessage}
          pending={deleteMutation.isPending}
          onCancel={() => { setConfirmDelete(null); setDeleteErrorMessage(null) }}
          onConfirm={() => deleteMutation.mutate(confirmDelete)}
        />
      )}
    </>
  )
}
