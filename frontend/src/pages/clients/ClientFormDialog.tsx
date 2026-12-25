/**
 * ClientFormDialog — Modal para crear y editar clientes.
 * La lógica vive en form/useClientForm.ts y cada paso en form/steps/.
 */
import { useState } from 'react'
import { X, Loader2, User, Wifi, Package, Layers, CreditCard, CheckCircle2 } from 'lucide-react'
import type { ComponentType } from 'react'
import { useClientForm } from './form/useClientForm'
import type { FormClient, StepId } from './form/schema'
import { SummaryPanel } from './form/SummaryPanel'
import { StepPersonal } from './form/steps/StepPersonal'
import { StepConnection } from './form/steps/StepConnection'
import { StepEquipment } from './form/steps/StepEquipment'
import { StepPlan } from './form/steps/StepPlan'
import { StepBilling } from './form/steps/StepBilling'
import { Overlay } from '@/components/ui/Overlay'

interface ClientFormDialogProps {
  open: boolean
  onClose: () => void
  client?: FormClient | null
  onSuccess: () => void
  initialRouterId?: string
  initialIp?: string
  /** Clases de la capa; por defecto la del diálogo estándar (útil para abrirlo sobre otras pantallas) */
  overlayClassName?: string
}

const STEPS: Array<{ id: StepId; label: string; icon: ComponentType<{ className?: string }> }> = [
  { id: 1, label: 'Cliente', icon: User },
  { id: 2, label: 'Conexión', icon: Wifi },
  { id: 3, label: 'Equipos', icon: Package },
  { id: 4, label: 'Plan y servicios', icon: Layers },
  { id: 5, label: 'Facturación', icon: CreditCard },
]

export function ClientFormDialog({ open, onClose, client, onSuccess, initialRouterId, initialIp, overlayClassName }: ClientFormDialogProps) {
  const ctx = useClientForm({ open, client, onSuccess, initialRouterId, initialIp })
  const {
    isEdit, step, setStep, errorMessage, handleSubmit, saveMutation, onFormError, hasChanges,
    stepsWithErrors, savedMessage, setSavedMessage, keepOpenRef,
  } = ctx
  const [confirmClose, setConfirmClose] = useState(false)

  // Con cambios sin guardar se pide confirmación antes de cerrar.
  const requestClose = () => (hasChanges ? setConfirmClose(true) : onClose())

  if (!open) return null

  return (
      <Overlay overlayClassName={overlayClassName} panelClassName="glass-card relative w-full max-w-6xl mx-4 animate-fade-in h-5/6 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border shrink-0">
          <h2 className="text-lg font-semibold text-foreground">
            {isEdit ? `Editar: ${client?.full_name}` : 'Registrar Nuevo Cliente'}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navegación por pestañas */}
        <div className="border-b border-border bg-secondary/10 shrink-0">
          <div className="flex overflow-x-auto">
            {STEPS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setStep(id)}
                className={`px-5 py-3 text-sm font-medium flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  step === id
                    ? 'border-brand-500 text-brand-400'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
                {stepsWithErrors.includes(id) && (
                  <span className="w-2 h-2 rounded-full bg-destructive" title="Hay campos por corregir" />
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Formulario */}
        <form onSubmit={handleSubmit((data) => saveMutation.mutate(data), onFormError)} className="flex flex-col flex-1 min-h-0">
          <div className="flex flex-1 min-h-0">
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {savedMessage && (
                <div className="flex items-center justify-between gap-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3 text-xs text-emerald-400">
                  <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4" />{savedMessage}</span>
                  <button type="button" onClick={() => setSavedMessage(null)} className="text-emerald-400/70 hover:text-emerald-300">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {errorMessage && (
                <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-3 text-xs text-destructive">
                  {errorMessage}
                </div>
              )}

              {step === 1 && <StepPersonal ctx={ctx} />}
              {step === 2 && <StepConnection ctx={ctx} />}
              {step === 3 && <StepEquipment ctx={ctx} />}
              {step === 4 && <StepPlan ctx={ctx} />}
              {step === 5 && <StepBilling ctx={ctx} />}
            </div>

            {/* Resumen del registro (solo en pantallas anchas) */}
            <aside className="hidden lg:block w-72 shrink-0 border-l border-border bg-secondary/10 overflow-y-auto p-5">
              <SummaryPanel ctx={ctx} />
            </aside>
          </div>

          {/* Acciones del modal */}
          <div className="flex justify-between items-center border-t border-border/50 px-5 py-4 shrink-0">
            <button
              type="button"
              onClick={requestClose}
              className="btn-secondary w-32 justify-center"
            >
              Cancelar
            </button>
            <div className="flex gap-3">
              {!isEdit && (
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  onClick={() => { keepOpenRef.current = true }}
                  className="btn-secondary justify-center cursor-pointer font-sans font-semibold"
                >
                  Guardar y crear otro
                </button>
              )}
              <button
                type="submit"
                disabled={saveMutation.isPending || (isEdit && !hasChanges)}
                title={isEdit && !hasChanges ? 'No hay cambios por guardar' : undefined}
                onClick={() => { keepOpenRef.current = false }}
                className={`w-44 justify-center cursor-pointer font-sans font-semibold transition-all duration-200 ${isEdit && !hasChanges
                  ? 'btn-secondary opacity-60 cursor-not-allowed'
                  : 'btn-primary ring-2 ring-brand-400/60 shadow-lg shadow-brand-500/30'
                  }`}
              >
                {saveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                {saveMutation.isPending ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Registrar'}
              </button>
            </div>
          </div>
        </form>

        {confirmClose && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/50">
            <div className="glass-card p-6 max-w-sm w-full mx-4 space-y-4">
              <h3 className="text-base font-semibold text-foreground">¿Descartar los cambios?</h3>
              <p className="text-sm text-muted-foreground">Hay cambios sin guardar. Si cierras ahora, se perderán.</p>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setConfirmClose(false)} className="btn-secondary">Seguir editando</button>
                <button type="button" onClick={() => { setConfirmClose(false); onClose() }} className="btn-primary">Descartar y cerrar</button>
              </div>
            </div>
          </div>
        )}
    </Overlay>
  )
}
