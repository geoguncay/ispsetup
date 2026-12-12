/** Eliminación desde Ajustes: qué hacer con la configuración del equipo y con los datos guardados. */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Database, Loader2, Server, Trash2, X } from 'lucide-react'

export type DeviceKind = 'router' | 'balanceador' | 'ap'

export interface DeviceDeletionOptions {
  cleanupRouterOs: boolean
  deleteHistoricalData: boolean
  confirmation?: string
}

type Choice = 'preserve_all' | 'remove_routeros' | 'remove_history' | 'remove_all'

const TEXTS: Record<DeviceKind, { cleanup: string; history: string }> = {
  router: {
    cleanup: 'Limpia listas, colas, PCQ, PPPoE y Traffic Flow administrados por el sistema.',
    history: 'Elimina definitivamente el router, sus clientes, tráfico, facturas, pagos, tickets y auditorías relacionadas.',
  },
  balanceador: {
    cleanup:
      'Quita el balanceo (marcas, rutas, tablas y Netwatch) y deja internet por el proveedor principal. Se conservan la LAN, el NAT y los bloqueos de DNS.',
    history: 'Elimina definitivamente el balanceador, su historial, eventos de puertos, estadísticas y auditorías.',
  },
  ap: {
    cleanup: '',
    history: 'Elimina definitivamente el punto de acceso, sus enlaces en el mapa de radio, muestras SNMP y registro de caídas.',
  },
}

const CHOICES: Array<{ value: Choice; title: string; icon: typeof Server; danger: boolean; apSupported?: boolean }> = [
  { value: 'preserve_all', title: 'Solo desactivar', icon: Server, danger: false, apSupported: true },
  { value: 'remove_routeros', title: 'Eliminar la configuración en RouterOS y conservar los datos', icon: Server, danger: false },
  { value: 'remove_history', title: 'Eliminar los datos históricos y conservar la configuración en RouterOS', icon: Database, danger: true, apSupported: true },
  { value: 'remove_all', title: 'Eliminar los datos históricos y la configuración en RouterOS', icon: Trash2, danger: true },
]

interface DeviceDeleteDialogProps {
  kind: DeviceKind
  name: string
  active: boolean
  pending: boolean
  error?: string | null
  onClose: () => void
  onConfirm: (options: DeviceDeletionOptions) => void
}

export function DeviceDeleteDialog({ kind, name, active, pending, error, onClose, onConfirm }: DeviceDeleteDialogProps) {
  const [choice, setChoice] = useState<Choice | null>(active ? 'preserve_all' : null)
  const [confirmation, setConfirmation] = useState('')

  const deletesHistory = choice === 'remove_history' || choice === 'remove_all'
  const cleansDevice = choice === 'remove_routeros' || choice === 'remove_all'
  const description = (value: Choice) => {
    if (value === 'preserve_all') return `Solo desactiva el ${kind} en ISPSETUP. No modifica el equipo ni elimina información.`
    if (value === 'remove_routeros') return TEXTS[kind].cleanup
    if (value === 'remove_history') return TEXTS[kind].history
    return `${TEXTS[kind].cleanup} ${TEXTS[kind].history}`
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div role="dialog" aria-label={`Eliminar ${kind}`} className="glass-card flex max-h-full w-full max-w-2xl animate-fade-in flex-col overflow-hidden border border-border/50">
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <div>
            <h3 className="text-lg font-semibold text-foreground">Eliminar {kind}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{name}</p>
          </div>
          <button type="button" title="Cerrar" onClick={onClose} disabled={pending} className="text-muted-foreground hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-5">
          {CHOICES.filter((option) => (active || option.value !== 'preserve_all') && (kind !== 'ap' || option.apSupported)).map(({ value, title, icon: Icon, danger }) => {
            const label = kind === 'ap' && value === 'remove_history' ? 'Eliminar definitivamente' : title
            return (
            <label
              key={value}
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${choice === value ? (danger ? 'border-destructive bg-destructive/10' : 'border-brand-500 bg-brand-500/10') : 'border-border hover:border-border/80'}`}
            >
              <input type="radio" name="device-deletion" checked={choice === value} onChange={() => setChoice(value)} className="mt-1" />
              <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${danger ? 'text-destructive' : 'text-brand-400'}`} />
              <span>
                <span className="block text-sm font-semibold text-foreground">{label}</span>
                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description(value)}</span>
              </span>
            </label>
            )
          })}

          {cleansDevice && kind === 'balanceador' && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
              El equipo debe estar en línea. Al quitar el balanceo las conexiones abiertas pueden cortarse, también la de ISPSETUP.
            </p>
          )}

          {deletesHistory && (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-4">
              <p className="text-sm font-semibold text-destructive">Esta acción es irreversible</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Escribe <strong className="text-foreground">{name}</strong> para confirmar.
              </p>
              <input
                type="text"
                aria-label="Nombre para confirmar"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                placeholder={name}
                className="input-field mt-3"
                autoComplete="off"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
          )}
        </div>

        <div className="flex shrink-0 justify-end gap-3 border-t border-border/50 px-5 py-4">
          <button type="button" onClick={onClose} disabled={pending} className="btn-secondary">Cancelar</button>
          <button
            type="button"
            onClick={() => onConfirm({
              cleanupRouterOs: cleansDevice,
              deleteHistoricalData: deletesHistory,
              confirmation: deletesHistory ? confirmation : undefined,
            })}
            disabled={pending || !choice || (deletesHistory && confirmation !== name)}
            className="btn-destructive"
          >
            {pending && <Loader2 className="h-4 w-4 animate-spin" />}
            {pending ? 'Eliminando…' : deletesHistory ? 'Eliminar definitivamente' : choice === 'remove_routeros' ? 'Eliminar configuración' : 'Desactivar'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
