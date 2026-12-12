import { createPortal } from 'react-dom'

interface DeactivateDeviceDialogProps {
  open: boolean
  kind: 'router' | 'balanceador' | 'AP'
  error?: string | null
  isPending: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** Eliminar desde Routers o Balanceadores solo desactiva; el borrado definitivo está en Ajustes. */
export function DeactivateDeviceDialog({ open, kind, error, isPending, onCancel, onConfirm }: DeactivateDeviceDialogProps) {
  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div role="dialog" aria-label={`Eliminar ${kind}`} className="glass-card p-6 w-full max-w-sm mx-4 animate-fade-in">
        <h3 className="text-lg font-semibold text-foreground mb-2">¿Eliminar {kind}?</h3>
        <p className="text-muted-foreground text-sm mb-4">
          El {kind} quedará desactivado, para eliminar definitivamente dirigir a Ajustes.
        </p>
        {error && (
          <div className="p-3 mb-4 rounded bg-destructive/10 border border-destructive/20 text-destructive text-xs">{error}</div>
        )}
        <div className="flex gap-3">
          <button type="button" onClick={onCancel} disabled={isPending} className="btn-secondary flex-1 justify-center">
            Cancelar
          </button>
          <button type="button" onClick={onConfirm} disabled={isPending} className="btn-destructive flex-1 justify-center">
            {isPending ? 'Eliminando...' : 'Eliminar'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
