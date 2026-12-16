/**
 * Confirmación de reactivar a un cliente suspendido por mora cuando hay cargo por reconexión: se suma a
 * su próxima factura mensual. Un administrador puede exonerarlo con motivo.
 */
import { useState } from 'react'
import { PlugZap } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { Field, Shell } from './billing/CollectionDialogs'
import { money } from './billing/types'

export function ReconnectionDialog({ amount, pending, onClose, onConfirm }: {
  amount: number
  pending: boolean
  onClose: () => void
  onConfirm: (waive?: { reason: string }) => void
}) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [waive, setWaive] = useState(false)
  const [reason, setReason] = useState('')
  const missingReason = waive && reason.trim().length < 3

  return (
    <Shell title="Reactivar cliente" icon={<PlugZap className="h-5 w-5 text-brand-400" />} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (missingReason) return
          onConfirm(waive ? { reason: reason.trim() } : undefined)
        }}
      >
        <p className="text-sm text-muted-foreground">
          El cliente estaba suspendido por falta de pago. Al reactivarlo se suma un{' '}
          <b className="text-foreground">cargo por reconexión de {money(amount)}</b> a su próxima factura mensual.
        </p>
        {isAdmin && (
          <>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
              Exonerar el cargo
            </label>
            {waive && (
              <Field label="Motivo" hint="Queda en la auditoría.">
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} className="input-field" autoFocus />
              </Field>
            )}
          </>
        )}
        <div className="flex gap-3 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary flex-1 justify-center">Cancelar</button>
          <button type="submit" disabled={pending || missingReason} className="btn-primary flex-1 justify-center disabled:opacity-50">
            {pending ? 'Reactivando…' : waive ? 'Reactivar sin cargo' : 'Reactivar con cargo'}
          </button>
        </div>
      </form>
    </Shell>
  )
}
