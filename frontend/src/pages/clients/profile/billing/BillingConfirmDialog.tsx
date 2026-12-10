import { useState } from 'react'
import { createPortal } from 'react-dom'

export interface BillingConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  /** Pide un motivo opcional (se envía al confirmar). */
  withReason?: boolean
  run: (reason: string) => Promise<unknown>
  successMessage: string
}

interface Props {
  request: BillingConfirmRequest | null
  onClose: () => void
  onDone: (message: string) => void
}

/** Confirmación de acciones de facturación (anular, eliminar), con el error del backend dentro del diálogo. */
export function BillingConfirmDialog({ request, onClose, onDone }: Props) {
  if (!request) return null
  // La clave reinicia motivo, error y estado en cada nueva confirmación.
  return <ConfirmBody key={request.title} request={request} onClose={onClose} onDone={onDone} />
}

function ConfirmBody({ request, onClose, onDone }: Props & { request: BillingConfirmRequest }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const confirm = async () => {
    setPending(true)
    setError(null)
    try {
      await request.run(reason)
      onDone(request.successMessage)
      onClose()
    } catch (err) {
      setError((err as { response?: { data?: { detail?: string } } })?.response?.data?.detail || 'No se pudo completar la acción')
    } finally {
      setPending(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="glass-card mx-4 w-full max-w-sm animate-fade-in p-6">
        <h3 className="mb-2 text-lg font-semibold text-foreground">{request.title}</h3>
        <p className="mb-4 text-sm text-muted-foreground">{request.message}</p>
        {request.withReason && (
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={255}
            rows={2}
            placeholder="Motivo (opcional)"
            className="input-field mb-4 text-sm"
          />
        )}
        {error && (
          <div className="mb-4 rounded border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">{error}</div>
        )}
        <div className="flex gap-3">
          <button onClick={onClose} className="btn-secondary flex-1 justify-center">Cancelar</button>
          <button onClick={confirm} disabled={pending} className="btn-destructive flex-1 justify-center">
            {pending ? 'Procesando…' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
