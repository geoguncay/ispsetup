/** Aviso en la tarjeta de un plan o servicio: cambio programado (con cancelar) o sincronización en curso. */
import { CalendarClock, Loader2, X } from 'lucide-react'
import { describeValues, formatDate, type PlanChange } from './changes'

export function OpenChangeNote({ change, canCancel, cancelling, onCancel }: {
  change: PlanChange
  canCancel: boolean
  cancelling: boolean
  onCancel: () => void
}) {
  if (change.status === 'applying') {
    return (
      <div className="flex items-center gap-2 bg-sky-500/10 border border-sky-500/20 rounded-lg px-2.5 py-2 text-[11px] text-sky-300">
        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
        <span>Aplicando el cambio en MikroTik a {change.affected_count} {change.affected_count === 1 ? 'cliente' : 'clientes'}…</span>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 bg-violet-500/10 border border-violet-500/20 rounded-lg px-2.5 py-2 text-[11px] text-violet-200">
      <CalendarClock className="w-3.5 h-3.5 shrink-0 mt-px" />
      <span className="flex-1">
        <span className="font-medium">Programado para el {formatDate(change.effective_at)}:</span>{' '}
        {describeValues(change.old_values, change.new_values).join(' · ')}
      </span>
      {canCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelling}
          className="shrink-0 flex items-center gap-1 text-violet-200/80 hover:text-white disabled:opacity-50"
          title="Cancelar el cambio programado"
        >
          {cancelling ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />}
          Cancelar
        </button>
      )}
    </div>
  )
}
