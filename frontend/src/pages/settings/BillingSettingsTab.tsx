/**
 * Ajustes de Sistema — contenedor de la pestaña "Facturación" en SettingsPage.
 *
 * Política global de cuándo se genera una factura y cuándo vence. Lo demás vive donde corresponde:
 * el modo de precio (con o sin impuesto) en cada plan y servicio, y las políticas de automatización
 * en cada cliente.
 */
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Receipt, Save, Loader2, FilePlus2, CalendarClock, Info } from 'lucide-react'
import { getSystemSettings, updateBilling, type BillingSettings } from '@/services/systemSettings'
import { saveButtonClass } from '@/lib/utils'
import { useFormDirty } from '@/hooks/useFormDirty'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void
type GenerationMode = 'fixed_day' | 'cutoff_date' | 'billing_start'
type DueMode = 'fixed_term' | 'cutoff_date'
type DueTime = 'start_of_day' | 'end_of_day'

const LABEL = 'text-xs font-semibold text-muted-foreground uppercase tracking-wider block'
const HINT = 'text-[11px] text-muted-foreground block'

/** Frase que resume la política configurada, para leerla de un vistazo. */
function describePolicy(
  generationMode: GenerationMode, day: number, time: string,
  dueMode: DueMode, graceDays: number, dueTime: DueTime,
): string {
  const when =
    generationMode === 'fixed_day'
      ? `el día ${day} de cada mes`
      : generationMode === 'cutoff_date'
        ? 'el día de corte de cada cliente'
        : 'el día en que cada cliente inició su facturación'
  const due =
    dueMode === 'fixed_term'
      ? graceDays === 0 ? 'el mismo día de la emisión' : `${graceDays} día${graceDays === 1 ? '' : 's'} después`
      : 'en la fecha de corte del cliente'
  const hour = dueTime === 'end_of_day' ? '23:59' : '00:00'
  return `Las facturas se generan ${when} a las ${time || '08:00'} y vencen ${due}, a las ${hour}.`
}

function BillingGeneralForm({
  data, onSaved, setStatusMessage,
}: { data: BillingSettings; onSaved: () => void; setStatusMessage: StatusSetter }) {
  const { formRef, isDirty, snapshot, checkDirty } = useFormDirty()
  useEffect(() => { snapshot() }, [snapshot])

  // Estado controlado para poder resumir la política y ocultar los campos que no aplican.
  const [generationMode, setGenerationMode] = useState<GenerationMode>(data.billing_generation_mode || 'fixed_day')
  const [fixedDay, setFixedDay] = useState(String(data.billing_default_payment_day ?? 5))
  const [generationTime, setGenerationTime] = useState(data.billing_generation_time || '08:00')
  const [dueMode, setDueMode] = useState<DueMode>(data.billing_due_mode || 'fixed_term')
  const [graceDays, setGraceDays] = useState(String(data.billing_default_grace_days ?? 10))
  const [dueTime, setDueTime] = useState<DueTime>(data.billing_due_time || 'end_of_day')

  const mutation = useMutation({
    mutationFn: updateBilling,
    onSuccess: () => {
      onSaved()
      snapshot()
      setStatusMessage({ type: 'success', text: 'Las políticas de facturación global se actualizaron correctamente.' })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setStatusMessage({ type: 'error', text: msg || 'Error al guardar la facturación.' })
    },
  })

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Receipt className="w-5 h-5 text-brand-400" />
          Configuración de Facturación
        </h3>
        <p className="text-xs text-muted-foreground mt-1">
          Cuándo se genera cada factura y cuándo vence. El precio con o sin impuesto se define en cada plan y
          servicio; aprobar facturas y detener la facturación de suspendidos, en cada cliente.
        </p>
      </div>

      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault()
          mutation.mutate({
            billing_generation_time: generationTime,
            billing_generation_mode: generationMode,
            ...(generationMode === 'fixed_day' ? { billing_default_payment_day: parseInt(fixedDay, 10) } : {}),
            billing_due_mode: dueMode,
            billing_due_time: dueTime,
            ...(dueMode === 'fixed_term' ? { billing_default_grace_days: parseInt(graceDays, 10) } : {}),
          })
        }}
        onChange={checkDirty}
        className="space-y-5"
      >
        {/* Resumen de la política vigente */}
        <div className="flex items-start gap-2 rounded-lg border border-brand-500/20 bg-brand-500/10 p-3 text-xs text-brand-300">
          <Info className="w-4 h-4 shrink-0 mt-px" />
          <span>
            {describePolicy(
              generationMode, parseInt(fixedDay, 10) || 5, generationTime,
              dueMode, parseInt(graceDays, 10) || 0, dueTime,
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Generación */}
          <section className="glass-card p-5 space-y-4 border border-border/60">
            <h4 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5">
              <FilePlus2 className="w-4 h-4" /> Generación de facturas
            </h4>

            <div className="space-y-1.5">
              <label htmlFor="generationMode" className={LABEL}>Qué día se genera</label>
              <select
                id="generationMode"
                name="generationMode"
                value={generationMode}
                onChange={(e) => setGenerationMode(e.target.value as GenerationMode)}
                className="input-field"
              >
                <option value="fixed_day">Día fijo del mes</option>
                <option value="cutoff_date">Día de corte del cliente</option>
                <option value="billing_start">Inicio de facturación del cliente</option>
              </select>
              <span className={HINT}>
                {generationMode === 'cutoff_date'
                  ? 'Se usa el día de corte configurado en el perfil de cada cliente.'
                  : generationMode === 'billing_start'
                    ? 'Se usa el día del mes en que inició la facturación de cada cliente.'
                    : 'Un mismo día del mes para todos los clientes.'}
              </span>
            </div>

            {generationMode === 'fixed_day' && (
              <div className="space-y-1.5">
                <label htmlFor="fixedDayGeneration" className={LABEL}>Día del mes (1 a 28)</label>
                <input
                  id="fixedDayGeneration"
                name="fixedDayGeneration"
                  type="number"
                  min="1"
                  max="28"
                  value={fixedDay}
                  onChange={(e) => setFixedDay(e.target.value)}
                  className="input-field font-mono"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="generationTime" className={LABEL}>Hora de generación</label>
              <input
                id="generationTime"
                name="generationTime"
                type="time"
                value={generationTime}
                onChange={(e) => setGenerationTime(e.target.value)}
                className="input-field font-mono"
              />
              <span className={HINT}>La tarea revisa cada día y genera las facturas a partir de esta hora.</span>
            </div>
          </section>

          {/* Vencimiento */}
          <section className="glass-card p-5 space-y-4 border border-border/60">
            <h4 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5">
              <CalendarClock className="w-4 h-4" /> Vencimiento de facturas
            </h4>

            <div className="space-y-1.5">
              <label htmlFor="dueMode" className={LABEL}>Cuándo vence</label>
              <select
                id="dueMode"
                name="dueMode"
                value={dueMode}
                onChange={(e) => setDueMode(e.target.value as DueMode)}
                className="input-field"
              >
                <option value="fixed_term">Plazo fijo desde la emisión</option>
                <option value="cutoff_date">Fecha de corte del cliente</option>
              </select>
              <span className={HINT}>
                {dueMode === 'cutoff_date'
                  ? 'Vence el día de corte configurado en el perfil del cliente.'
                  : 'Vence una cantidad fija de días después de emitida.'}
              </span>
            </div>

            {dueMode === 'fixed_term' && (
              <div className="space-y-1.5">
                <label htmlFor="defaultGraceDays" className={LABEL}>Días de plazo</label>
                <input
                  id="defaultGraceDays"
                name="defaultGraceDays"
                  type="number"
                  min="0"
                  value={graceDays}
                  onChange={(e) => setGraceDays(e.target.value)}
                  className="input-field font-mono"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="dueTime" className={LABEL}>Hora del vencimiento</label>
              <select
                id="dueTime"
                name="dueTime"
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value as DueTime)}
                className="input-field"
              >
                <option value="end_of_day">Fin del día (23:59:59)</option>
                <option value="start_of_day">Inicio del día (00:00:00)</option>
              </select>
            </div>

            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Los días de gracia antes de suspender (extra, después del vencimiento) se configuran en la pestaña
              Suspensión.
            </p>
          </section>
        </div>

        <div className="flex justify-end pt-4 border-t border-border/50">
          <button type="submit" disabled={mutation.isPending} className={saveButtonClass(isDirty, mutation.isPending)}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {mutation.isPending ? 'Guardando...' : 'Guardar'}
          </button>
        </div>
      </form>
    </div>
  )
}

export function BillingSettingsTab({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()

  const { data, isLoading } = useQuery({
    queryKey: ['system-settings'],
    queryFn: getSystemSettings,
    enabled: isAdmin,
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['system-settings'] })

  if (isLoading || !data) {
    return (
      <div className="glass-card p-12 flex items-center justify-center animate-fade-in">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="animate-fade-in">
      <BillingGeneralForm data={data.billing} onSaved={invalidate} setStatusMessage={setStatusMessage} />
    </div>
  )
}
