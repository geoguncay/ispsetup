/**
 * Filtros por estado con contadores.
 */
import { Dispatch, SetStateAction } from 'react'
import { FilterChips } from '../../shared'
import { Plan, StatusFilter } from '../planModel'
interface PlansFilterSectionProps {
  counts: Record<StatusFilter, number>
  plans: Plan[]
  setStatusFilter: Dispatch<SetStateAction<StatusFilter>>
  statusFilter: StatusFilter
}

export function PlansFilterSection({ counts, plans, setStatusFilter, statusFilter }: PlansFilterSectionProps) {
  return (
    <>
      {plans.length > 0 && (
        <FilterChips
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'Todos', count: counts.all },
            { value: 'active', label: 'Activos', count: counts.active },
            { value: 'hidden', label: 'Ocultos', count: counts.hidden },
            { value: 'discontinued', label: 'Descontinuados', count: counts.discontinued },
          ]}
        />
      )}

    </>
  )
}
