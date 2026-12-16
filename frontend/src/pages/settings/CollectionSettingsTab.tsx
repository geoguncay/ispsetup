/**
 * Ajustes de Cobranza: recargo por mora y plazo máximo de las promesas de pago
 * (GET/PUT /settings/system/collection).
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Loader2, Percent, PlugZap, Save, UserX } from 'lucide-react'
import api from '@/services/api'
import { saveButtonClass } from '@/lib/utils'
import type { CollectionSettings } from '@/pages/clients/profile/billing/useClientBilling'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

const label = 'text-xs font-semibold text-muted-foreground uppercase tracking-wider block'
const hint = 'text-[11px] text-muted-foreground block'

function CollectionForm({ data, setStatusMessage }: { data: CollectionSettings; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  // Se monta con `key` por versión de los datos: al guardar, el formulario arranca de lo guardado.
  const [form, setForm] = useState(data)
  const dirty = JSON.stringify(form) !== JSON.stringify(data)
  const set = (patch: Partial<CollectionSettings>) => setForm((f) => ({ ...f, ...patch }))

  const mutation = useMutation({
    mutationFn: async (body: CollectionSettings) => (await api.put('/settings/system/collection', body)).data as CollectionSettings,
    onSuccess: (saved) => {
      queryClient.setQueryData(['collection-settings'], saved)
      setStatusMessage({ type: 'success', text: 'Ajustes de cobranza guardados.' })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setStatusMessage({ type: 'error', text: typeof msg === 'string' ? msg : 'Error al guardar los ajustes de cobranza.' })
    },
  })

  const example = form.late_fee_mode === 'percent'
    ? `Ej.: factura con saldo de $25.00 → recargo de $${(25 * (form.late_fee_value || 0) / 100).toFixed(2)}`
    : `Ej.: cada factura vencida suma $${Number(form.late_fee_value || 0).toFixed(2)}`

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); mutation.mutate(form) }}
      className="glass-card p-6 space-y-6"
    >
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Percent className="w-5 h-5 text-brand-400" /> Recargo por mora
        </h3>
        <p className="text-muted-foreground text-xs mt-1">
          Se agrega una sola vez a cada factura con saldo, como línea «Recargo por mora», cuando pasan los días indicados desde su vencimiento.
          Lo aplica la verificación diaria de vencimientos. Se puede descontar con una nota de crédito.
        </p>
      </div>

      <div className="flex items-start gap-3">
        <label className="relative inline-flex items-center cursor-pointer select-none flex-shrink-0 mt-0.5">
          <input type="checkbox" checked={form.late_fee_enabled} onChange={(e) => set({ late_fee_enabled: e.target.checked })} className="sr-only peer" />
          <div className="w-9 h-5 bg-secondary rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white"></div>
        </label>
        <div>
          <span className="text-sm font-medium text-foreground block">Cobrar recargo por mora</span>
          <span className="text-xs text-muted-foreground">Desactivado no se agrega ningún recargo; los ya aplicados se mantienen.</span>
        </div>
      </div>

      <fieldset disabled={!form.late_fee_enabled} className="grid grid-cols-1 gap-4 sm:grid-cols-3 disabled:opacity-50">
        <div className="space-y-1.5">
          <span className={label}>Tipo</span>
          <select value={form.late_fee_mode} onChange={(e) => set({ late_fee_mode: e.target.value as CollectionSettings['late_fee_mode'] })} className="input-field">
            <option value="fixed">Monto fijo</option>
            <option value="percent">% del saldo pendiente</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <span className={label}>{form.late_fee_mode === 'percent' ? 'Porcentaje (%)' : 'Monto ($)'}</span>
          <input type="number" min={0} step="0.01" value={form.late_fee_value} onChange={(e) => set({ late_fee_value: Number(e.target.value) })} className="input-field font-mono" />
          <span className={hint}>{example}</span>
        </div>
        <div className="space-y-1.5">
          <span className={label}>Días tras el vencimiento</span>
          <input type="number" min={0} max={180} value={form.late_fee_after_days} onChange={(e) => set({ late_fee_after_days: Number(e.target.value) })} className="input-field font-mono" />
          <span className={hint}>0 = el mismo día en que vence.</span>
        </div>
      </fieldset>

      <div className="space-y-4 border-t border-border/50 pt-5">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <PlugZap className="w-5 h-5 text-brand-400" /> Cargo por reconexión
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            Al reactivar a un cliente suspendido por falta de pago se suma a su próxima factura mensual. Las suspensiones
            manuales no lo generan. Un plan puede tener su propio valor (pestaña «Precio y contrato» del plan). Al reactivar, un
            administrador puede exonerarlo con motivo.
          </p>
        </div>
        <label className="flex items-center gap-3 text-sm text-foreground">
          <input type="checkbox" checked={form.reconnection_fee_enabled} onChange={(e) => set({ reconnection_fee_enabled: e.target.checked })} />
          Cobrar cargo por reconexión
        </label>
        <fieldset disabled={!form.reconnection_fee_enabled} className="max-w-xs space-y-1.5 disabled:opacity-50">
          <span className={label}>Valor predeterminado ($, IVA incluido)</span>
          <input type="number" min={0} step="0.01" value={form.reconnection_fee_value} onChange={(e) => set({ reconnection_fee_value: Number(e.target.value) })} className="input-field font-mono" />
        </fieldset>
      </div>

      <div className="space-y-4 border-t border-border/50 pt-5">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <UserX className="w-5 h-5 text-brand-400" /> Cargo por cancelación anticipada
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            Se factura al dar de baja a un cliente dentro de su permanencia. El monto lleva el IVA incluido; esta tasa solo
            define el desglose de la factura. Confírmala con tu contador.
          </p>
        </div>
        <label className="block max-w-xs space-y-1.5">
          <span className={label}>IVA del cargo (%)</span>
          <input type="number" min={0} max={100} step="0.01" value={form.early_termination_tax_rate} onChange={(e) => set({ early_termination_tax_rate: Number(e.target.value) })} className="input-field font-mono" />
        </label>
      </div>

      <div className="space-y-4 border-t border-border/50 pt-5">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-brand-400" /> Promesas de pago
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            Mientras una promesa está vigente la suspensión automática no suspende al cliente. Al vencer se marca cumplida o incumplida.
          </p>
        </div>
        <div className="max-w-xs space-y-1.5">
          <span className={label}>Plazo máximo (días)</span>
          <input type="number" min={1} max={60} value={form.promise_max_days} onChange={(e) => set({ promise_max_days: Number(e.target.value) })} className="input-field font-mono" />
          <span className={hint}>Hasta cuántos días desde hoy se puede comprometer el pago.</span>
        </div>
      </div>

      <div className="flex justify-end pt-4 border-t border-border/50">
        <button type="submit" disabled={mutation.isPending} className={saveButtonClass(dirty, mutation.isPending)}>
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {mutation.isPending ? 'Guardando...' : 'Guardar'}
        </button>
      </div>
    </form>
  )
}

export function CollectionSettingsTab({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const { data, isLoading } = useQuery<CollectionSettings>({
    queryKey: ['collection-settings'],
    queryFn: async () => (await api.get('/settings/system/collection')).data,
    enabled: isAdmin,
  })
  if (isLoading || !data) {
    return (
      <div className="glass-card p-12 flex items-center justify-center animate-fade-in">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    )
  }
  return <CollectionForm key={JSON.stringify(data)} data={data} setStatusMessage={setStatusMessage} />
}
