/**
 * Confirmación dentro de un modal para las acciones del mapa (mover, eliminar).
 * `confirm(mensaje)` devuelve una promesa que se resuelve con la elección del usuario;
 * `confirmDialog` se renderiza una vez en la pantalla del mapa.
 */
import { useCallback, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Overlay } from '@/components/ui/Overlay'

const OVERLAY = 'fixed inset-0 z-[2000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm'

interface PendingConfirm {
  message: string
  resolve: (ok: boolean) => void
}

export function useMapConfirm() {
  const [pending, setPending] = useState<PendingConfirm | null>(null)

  const confirm = useCallback(
    (message: string) => new Promise<boolean>((resolve) => setPending({ message, resolve })),
    [],
  )

  const answer = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }

  const confirmDialog = pending ? (
    <Overlay overlayClassName={OVERLAY} panelClassName="glass-card w-full max-w-sm p-5 space-y-4 animate-fade-in">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
        <p className="text-sm text-foreground">{pending.message}</p>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary px-4 py-1.5 text-xs" onClick={() => answer(false)}>
          Cancelar
        </button>
        <button type="button" className="btn-primary px-4 py-1.5 text-xs" onClick={() => answer(true)} autoFocus>
          Confirmar
        </button>
      </div>
    </Overlay>
  ) : null

  return { confirm, confirmDialog }
}
