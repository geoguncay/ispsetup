/**
 * Diálogo para aplicar cambios programados a clientes del plan.
 */
import { Dispatch, SetStateAction } from 'react'
import { UseMutationResult } from '@tanstack/react-query'
import { ApplyChangeDialog } from '../../changes/ApplyChangeDialog'
import { type ApplyOptions } from '../../changes/changes'
import { Plan, PlanFormData } from '../planModel'
type SaveVars = { data: PlanFormData; options?: ApplyOptions }

interface PlansApplyChangeSectionProps {
  applyError: string | null
  applyRequest: { data: PlanFormData; changes: Record<string, unknown> } | null
  editingPlan: Plan | null
  saveMutation: UseMutationResult<void, unknown, SaveVars>
  setApplyRequest: Dispatch<SetStateAction<{ data: PlanFormData; changes: Record<string, unknown> } | null>>
}

export function PlansApplyChangeSection({ applyError, applyRequest, editingPlan, saveMutation, setApplyRequest }: PlansApplyChangeSectionProps) {
  return (
    <>
      {applyRequest && editingPlan && (
        <ApplyChangeDialog
          target="plan"
          targetId={editingPlan.id}
          targetName={editingPlan.name}
          oldValues={editingPlan as unknown as Record<string, unknown>}
          newValues={applyRequest.changes}
          pending={saveMutation.isPending}
          error={applyError}
          onCancel={() => setApplyRequest(null)}
          onConfirm={(options) => saveMutation.mutate({ data: applyRequest.data, options })}
        />
      )}

    </>
  )
}
