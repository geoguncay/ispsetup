/**
 * InstallationTypesPage — catálogo de instalaciones: pagadas o gratis con permanencia, con el cargo por
 * cancelación anticipada y un simulador de cuánto pagaría el cliente si se retira en cada mes.
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Edit2, PlusCircle, RefreshCw, Trash2, Wrench, CalendarClock, AlertTriangle, History } from 'lucide-react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getFiscalSettings } from '@/services/systemSettings'
import { computePriceBreakdown } from '@/lib/pricing'
import { effectiveTaxRate, MEDIUM_LABELS, type Medium } from '@/lib/plans'
import { Badge, Checkbox, ConfirmDelete, ErrorBox, Field, FilterChips, FormActions, Modal } from '../shared'
import { apiError, money } from '../format'
import { earlyTerminationFee, type EarlyTerminationMode } from './earlyTermination'
import { LegacyInstallationsDialog, type LegacyService } from './LegacyInstallationsDialog'

type Mode = 'paid' | 'free_commitment'

interface InstallationType {
  id: string
  name: string
  description: string | null
  mode: Mode
  price: number
  price_includes_tax: boolean
  tax_rate: number | null
  commitment_months: number | null
  early_termination_mode: EarlyTerminationMode
  early_termination_value: number | null
  medium: Medium | null
  sri_code: string | null
  active: boolean
  plans_using: number
}

const MODE_LABELS: Record<Mode, string> = { paid: 'Pagada', free_commitment: 'Gratis con permanencia' }

const ETF_LABELS: Record<EarlyTerminationMode, string> = {
  prorated: 'Proporcional a lo que falta (recomendado)',
  fixed: 'Monto fijo',
  remaining_months: 'Monto por cada mes que falta',
}

const nullableNumber = (min: number, max: number, message: string) => z.preprocess(
  (value) => (value === '' || value == null || Number.isNaN(Number(value)) ? null : Number(value)),
  z.number().min(min, message).max(max, message).nullable(),
)
const emptyToNull = (value: unknown) => (value === '' || value == null ? null : value)

const schema = z.object({
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  description: z.preprocess(emptyToNull, z.string().max(255).nullable()),
  mode: z.enum(['paid', 'free_commitment']),
  price: z.coerce.number().min(0, 'No puede ser negativo'),
  price_includes_tax: z.boolean(),
  tax_rate: nullableNumber(0, 100, 'Entre 0 y 100'),
  commitment_months: nullableNumber(1, 60, 'Entre 1 y 60 meses'),
  early_termination_mode: z.enum(['prorated', 'fixed', 'remaining_months']),
  early_termination_value: nullableNumber(0, 100000, 'No puede ser negativo'),
  medium: z.preprocess(emptyToNull, z.enum(['fiber', 'radio']).nullable()),
  sri_code: z.preprocess(emptyToNull, z.string().max(25).nullable()),
  active: z.boolean(),
}).superRefine((d, ctx) => {
  if (d.mode === 'free_commitment' && !d.commitment_months) {
    ctx.addIssue({ path: ['commitment_months'], code: 'custom', message: 'La instalación gratis necesita meses de permanencia' })
  }
  if (d.commitment_months && d.early_termination_mode !== 'prorated' && !(d.early_termination_value && d.early_termination_value > 0)) {
    ctx.addIssue({ path: ['early_termination_value'], code: 'custom', message: 'Indica el valor del cargo' })
  }
})

type FormData = z.infer<typeof schema>

const EMPTY: FormData = {
  name: '', description: null, mode: 'paid', price: 60, price_includes_tax: true, tax_rate: null,
  commitment_months: null, early_termination_mode: 'prorated', early_termination_value: null,
  medium: null, sri_code: null, active: true,
}

type ModeFilter = 'all' | Mode

export function InstallationTypesPage() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<InstallationType | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<InstallationType | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [filter, setFilter] = useState<ModeFilter>('all')
  const [legacyOpen, setLegacyOpen] = useState(false)

  const { data: items = [], isLoading } = useQuery<InstallationType[]>({
    queryKey: ['installation-types'],
    queryFn: async () => (await api.get('/installation-types')).data,
  })
  // Servicios de pago único del sistema anterior que aún se pueden pasar a instalaciones (Fase 7).
  const { data: legacy = [] } = useQuery<LegacyService[]>({
    queryKey: ['installation-types-legacy'],
    queryFn: async () => (await api.get('/installation-types/legacy')).data,
    enabled: isAdmin,
  })
  const legacyPending = legacy.filter((s) => s.pending_clients > 0 || s.charged_invoices > 0)
  const { data: fiscal } = useQuery({ queryKey: ['fiscal-settings'], queryFn: getFiscalSettings })
  const globalRate = fiscal?.fiscal_tax_rate ?? 0
  const taxName = fiscal?.fiscal_tax_name || 'IVA'

  const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema) as unknown as Resolver<FormData>,
  })

  const save = useMutation({
    mutationFn: async (data: FormData) => {
      if (editing) await api.put(`/installation-types/${editing.id}`, data)
      else await api.post('/installation-types', data)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['installation-types'] })
      setDialogOpen(false)
    },
    onError: (err) => setErrorMessage(apiError(err, 'Error al guardar la instalación')),
  })

  const remove = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/installation-types/${id}`) },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['installation-types'] })
      queryClient.invalidateQueries({ queryKey: ['plans'] })
      setConfirmDelete(null)
    },
    onError: (err) => setDeleteError(apiError(err, 'No se pudo eliminar')),
  })

  const open = (item: InstallationType | null) => {
    setEditing(item)
    setErrorMessage(null)
    reset(item ? {
      name: item.name, description: item.description, mode: item.mode, price: item.price,
      price_includes_tax: item.price_includes_tax, tax_rate: item.tax_rate, commitment_months: item.commitment_months,
      early_termination_mode: item.early_termination_mode, early_termination_value: item.early_termination_value,
      medium: item.medium, sri_code: item.sri_code, active: item.active,
    } : EMPTY)
    setDialogOpen(true)
  }

  const w = watch()
  const formRate = w.tax_rate === null || w.tax_rate === undefined || (w.tax_rate as unknown) === '' ? globalRate : Number(w.tax_rate)
  const formTotal = computePriceBreakdown(Number(w.price) || 0, formRate, w.price_includes_tax === false ? 'excluded' : 'included').total
  const formMonths = Number(w.commitment_months) || 0
  const formEtfValue = Number(w.early_termination_value) || 0
  // Beneficio que se recupera: en gratis, todo el valor de referencia; en pagada, nada (salvo un cargo fijo).
  const formBenefit = w.mode === 'free_commitment' ? formTotal : 0

  const counts = { all: items.length, paid: items.filter((i) => i.mode === 'paid').length, free_commitment: items.filter((i) => i.mode === 'free_commitment').length }
  const visible = filter === 'all' ? items : items.filter((i) => i.mode === filter)

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64 gap-3 text-muted-foreground">
        <RefreshCw className="w-5 h-5 animate-spin" />
        <span>Cargando instalaciones...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Wrench className="w-6 h-6 text-cyan-400" />
            Instalaciones
          </h1>
        </div>
        {isAdmin && (
          <div className="flex flex-col sm:flex-row gap-2">
            {legacyPending.length > 0 && (
              <button onClick={() => setLegacyOpen(true)} className="btn-secondary w-full sm:w-auto justify-center">
                <History className="w-4 h-4" />
                Traer del sistema anterior
              </button>
            )}
            <button onClick={() => open(null)} className="btn-primary w-full sm:w-auto justify-center">
              <PlusCircle className="w-4 h-4" />
              Agregar instalación
            </button>
          </div>
        )}
      </div>

      {legacyOpen && <LegacyInstallationsDialog services={legacy} onClose={() => setLegacyOpen(false)} />}

      {items.length > 0 && (
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'Todas', count: counts.all },
            { value: 'paid', label: 'Pagadas', count: counts.paid },
            { value: 'free_commitment', label: 'Gratis con permanencia', count: counts.free_commitment },
          ]}
        />
      )}

      {items.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Wrench className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin instalaciones registradas</h3>
          <p className="text-muted-foreground text-sm mb-6">
            Crea, por ejemplo, "Instalación fibra" pagada y "Instalación gratis 12 meses" con permanencia.
          </p>
          {isAdmin && (
            <button onClick={() => open(null)} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primera instalación
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visible.map((item) => {
            const rate = effectiveTaxRate(item, globalRate)
            const total = computePriceBreakdown(item.price, rate, item.price_includes_tax ? 'included' : 'excluded').total
            const months = item.commitment_months ?? 0
            const example = months > 1 ? Math.ceil(months / 2) : 0
            const exampleFee = example ? earlyTerminationFee({
              mode: item.early_termination_mode, value: item.early_termination_value ?? 0,
              benefit: item.mode === 'free_commitment' ? total : 0, commitmentMonths: months, monthsElapsed: example,
            }) : 0
            return (
              <div key={item.id} className={`glass-card flex flex-col justify-between ${item.active ? '' : 'opacity-60'}`}>
                <div className="h-[3px] w-full bg-gradient-to-r from-cyan-500 to-cyan-400/40" />
                <div className="p-5 space-y-3 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-foreground truncate">{item.name}</h3>
                      <div className="flex flex-wrap gap-1 mt-1">
                        <Badge tone={item.mode === 'paid' ? 'blue' : 'green'}>{MODE_LABELS[item.mode]}</Badge>
                        {item.medium && <Badge tone="slate">{MEDIUM_LABELS[item.medium]}</Badge>}
                        {!item.active && <Badge tone="slate">Inactiva</Badge>}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {item.mode === 'paid' ? (
                        <div className="text-xl font-bold text-cyan-400 font-mono">{money(total)}</div>
                      ) : (
                        <>
                          <div className="text-xl font-bold text-emerald-400">Gratis</div>
                          <div className="text-[10px] text-muted-foreground font-mono">ref. {money(total)}</div>
                        </>
                      )}
                    </div>
                  </div>
                  {item.description && <p className="text-xs text-muted-foreground line-clamp-2">{item.description}</p>}
                  {months > 0 ? (
                    <div className="rounded-lg border border-border/50 p-2.5 text-[11px] space-y-1">
                      <p className="flex items-center gap-1.5 text-foreground"><CalendarClock className="w-3.5 h-3.5 text-cyan-400" />Permanencia de {months} meses</p>
                      <p className="text-muted-foreground">{ETF_LABELS[item.early_termination_mode]}</p>
                      {example > 0 && (
                        <p className="text-muted-foreground">Si se retira en el mes {example}: <span className="font-mono text-foreground">{money(exampleFee)}</span></p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">Sin permanencia.</p>
                  )}
                  {item.plans_using > 0 && (
                    <p className="text-[11px] text-muted-foreground">Sugerida en {item.plans_using} plan(es).</p>
                  )}
                </div>
                {isAdmin && (
                  <div className="flex justify-end gap-2 border-t border-border/50 px-5 py-3">
                    <button onClick={() => open(item)} className="btn-secondary py-1.5 px-3 text-xs"><Edit2 className="w-3.5 h-3.5" />Editar</button>
                    <button onClick={() => { setConfirmDelete(item); setDeleteError(null) }} className="btn-destructive py-1.5 px-3 text-xs"><Trash2 className="w-3.5 h-3.5" />Eliminar</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {dialogOpen && (
        <Modal title={editing ? `Editar: ${editing.name}` : 'Agregar instalación'} onClose={() => setDialogOpen(false)}>
          <form onSubmit={handleSubmit((d) => save.mutate(d))} className="p-5 space-y-4">
            <ErrorBox message={errorMessage} />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Nombre *" error={errors.name?.message} className="md:col-span-2">
                <input {...register('name')} placeholder="Instalación fibra" className="input-field" />
              </Field>
              <Field label="Descripción" className="md:col-span-2">
                <textarea {...register('description')} rows={2} className="input-field resize-none py-2 text-sm" placeholder="Incluye hasta 100 m de cable, ONU en comodato..." />
              </Field>
              <Field label="Tipo">
                <select {...register('mode')} className="input-field text-sm cursor-pointer">
                  <option value="paid">Pagada</option>
                  <option value="free_commitment">Gratis con permanencia</option>
                </select>
              </Field>
              <Field label="Medio">
                <select {...register('medium')} className="input-field text-sm cursor-pointer">
                  <option value="">Fibra y radio</option>
                  <option value="fiber">Solo fibra</option>
                  <option value="radio">Solo radio</option>
                </select>
              </Field>
              <Field
                label={w.mode === 'paid' ? 'Precio ($) *' : 'Valor de referencia ($) *'}
                error={errors.price?.message}
                hint={w.mode === 'paid' ? undefined : 'Lo que cuesta la instalación: se muestra como bonificado en la factura y sirve para el cargo por cancelación.'}
              >
                <input type="number" step="0.01" {...register('price')} className="input-field font-mono text-sm" />
                <Checkbox {...register('price_includes_tax')} label="El precio ya incluye el impuesto" />
              </Field>
              <Field label={`Tasa de ${taxName} propia (%)`} error={errors.tax_rate?.message} hint={`Vacío: tasa global (${globalRate}%). Total: ${money(formTotal)}`}>
                <input type="number" step="0.01" placeholder={`Global: ${globalRate}`} {...register('tax_rate')} className="input-field font-mono text-sm" />
              </Field>
              <Field
                label={`Permanencia (meses)${w.mode === 'free_commitment' ? ' *' : ''}`}
                error={errors.commitment_months?.message}
                hint={w.mode === 'paid' ? 'Opcional, por ejemplo si la instalación tiene descuento.' : 'Cuenta desde la fecha de instalación.'}
              >
                <input type="number" min={1} max={60} {...register('commitment_months')} className="input-field font-mono text-sm" placeholder={w.mode === 'paid' ? 'Sin permanencia' : '12'} />
              </Field>
              <Field label="Código de producto (SRI)">
                <input {...register('sri_code')} className="input-field font-mono text-sm" placeholder="INST-01" />
              </Field>
              {formMonths > 0 && (
                <>
                  <Field label="Cargo por cancelación anticipada">
                    <select {...register('early_termination_mode')} className="input-field text-sm cursor-pointer">
                      <option value="prorated">{ETF_LABELS.prorated}</option>
                      <option value="fixed">{ETF_LABELS.fixed}</option>
                      <option value="remaining_months">{ETF_LABELS.remaining_months}</option>
                    </select>
                  </Field>
                  {w.early_termination_mode !== 'prorated' ? (
                    <Field
                      label={w.early_termination_mode === 'fixed' ? 'Monto fijo ($) *' : 'Monto por mes que falta ($) *'}
                      error={errors.early_termination_value?.message}
                    >
                      <input type="number" step="0.01" {...register('early_termination_value')} className="input-field font-mono text-sm" />
                    </Field>
                  ) : <div />}
                  {w.early_termination_mode !== 'prorated' && (
                    <p className="md:col-span-2 flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-400">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      La regulación limita lo que se puede cobrar a quien termina el contrato. Valida este modo con tu asesor legal.
                    </p>
                  )}
                  <TerminationPreview
                    months={formMonths}
                    feeAt={(elapsed) => earlyTerminationFee({
                      mode: w.early_termination_mode, value: formEtfValue, benefit: formBenefit,
                      commitmentMonths: formMonths, monthsElapsed: elapsed,
                    })}
                  />
                </>
              )}
              <div className="md:col-span-2">
                <Checkbox {...register('active')} label="Activa" hint="Las inactivas no se ofrecen al registrar clientes." />
              </div>
            </div>
            <FormActions pending={save.isPending} submitLabel={editing ? 'Guardar cambios' : 'Agregar instalación'} onCancel={() => setDialogOpen(false)} />
          </form>
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDelete
          title="¿Eliminar instalación?"
          message={confirmDelete.plans_using
            ? `Está sugerida en ${confirmDelete.plans_using} plan(es); esos planes quedarán sin instalación sugerida. Si ya no la ofreces, puedes desactivarla.`
            : 'Esta acción no se puede deshacer. Si ya no la ofreces, puedes desactivarla.'}
          error={deleteError}
          pending={remove.isPending}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => remove.mutate(confirmDelete.id)}
        />
      )}
    </div>
  )
}

/** Tabla compacta: cuánto pagaría el cliente si se retira en cada mes de la permanencia. */
function TerminationPreview({ months, feeAt }: { months: number; feeAt: (elapsed: number) => number }) {
  const step = months <= 12 ? 1 : Math.ceil(months / 12)
  const points: number[] = []
  for (let m = 1; m < months; m += step) points.push(m)
  if (points.length === 0) return null
  return (
    <div className="md:col-span-2 rounded-lg border border-border/50 p-3">
      <p className="text-[11px] font-semibold text-foreground mb-2">Si se retira en el mes…</p>
      <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
        {points.map((m) => (
          <div key={m} className="rounded bg-secondary/40 px-2 py-1 text-center">
            <div className="text-[10px] text-muted-foreground">mes {m}</div>
            <div className="text-xs font-mono text-foreground">{money(feeAt(m))}</div>
          </div>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground mt-2">Desde el mes {months} ya no hay cargo.</p>
    </div>
  )
}
