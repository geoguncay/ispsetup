/**
 * PromotionsPage — catálogo de promociones: tipo de descuento, duración, vigencia para contratar,
 * planes donde aplica, permanencia exigida y cupo.
 *
 * Aplicar una promoción a un cliente y descontarla en la factura llega en la Fase 3
 * (docs/PLAN_INSTALACION_SERVICIOS.md); aquí solo se arma el catálogo.
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { BadgePercent, Edit2, PlusCircle, RefreshCw, Trash2, CalendarRange, CalendarClock, Ticket } from 'lucide-react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { Badge, Checkbox, ConfirmDelete, ErrorBox, Field, FilterChips, FormActions, Modal } from '../shared'
import { apiError } from '../format'
import { describeDiscount } from './describe'

type DiscountType = 'percent' | 'fixed_amount' | 'fixed_price' | 'free_months'
type AppliesTo = 'plan' | 'services' | 'installation' | 'all'
type Eligibility = 'new_clients' | 'existing_clients' | 'all'

interface Promotion {
  id: string
  name: string
  description: string | null
  code: string | null
  discount_type: DiscountType
  value: number | null
  duration_months: number | null
  applies_to: AppliesTo
  valid_from: string | null
  valid_to: string | null
  eligibility: Eligibility
  commitment_months: number | null
  stackable: boolean
  max_redemptions: number | null
  redemptions: number
  active: boolean
  available: boolean
  plan_ids: string[]
}

interface PlanOption { id: string; name: string; price: number; status?: string }

const APPLIES_LABELS: Record<AppliesTo, string> = {
  plan: 'Plan de internet', services: 'Servicios adicionales', installation: 'Instalación', all: 'Todo',
}
const ELIGIBILITY_LABELS: Record<Eligibility, string> = {
  new_clients: 'Clientes nuevos', existing_clients: 'Clientes actuales', all: 'Todos los clientes',
}

function formatDate(value: string | null): string {
  if (!value) return ''
  const [y, m, d] = value.split('-')
  return `${d}/${m}/${y}`
}

const nullableNumber = (min: number, max: number, message: string) => z.preprocess(
  (value) => (value === '' || value == null || Number.isNaN(Number(value)) ? null : Number(value)),
  z.number().min(min, message).max(max, message).nullable(),
)
const emptyToNull = (value: unknown) => (value === '' || value == null ? null : value)

const schema = z.object({
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  description: z.preprocess(emptyToNull, z.string().max(255).nullable()),
  code: z.preprocess(emptyToNull, z.string().min(2, 'Mínimo 2 caracteres').max(40).nullable()),
  discount_type: z.enum(['percent', 'fixed_amount', 'fixed_price', 'free_months']),
  value: nullableNumber(0, 100000, 'Valor inválido'),
  duration_months: nullableNumber(1, 60, 'Entre 1 y 60 meses'),
  applies_to: z.enum(['plan', 'services', 'installation', 'all']),
  valid_from: z.preprocess(emptyToNull, z.string().nullable()),
  valid_to: z.preprocess(emptyToNull, z.string().nullable()),
  eligibility: z.enum(['new_clients', 'existing_clients', 'all']),
  commitment_months: nullableNumber(1, 60, 'Entre 1 y 60 meses'),
  stackable: z.boolean(),
  max_redemptions: nullableNumber(1, 1000000, 'Mínimo 1'),
  active: z.boolean(),
  plan_ids: z.array(z.string()),
}).superRefine((d, ctx) => {
  if (d.discount_type === 'free_months') {
    if (!d.duration_months) ctx.addIssue({ path: ['duration_months'], code: 'custom', message: 'Indica cuántos meses gratis' })
    if (d.applies_to === 'installation') ctx.addIssue({ path: ['applies_to'], code: 'custom', message: 'Los meses gratis no aplican a la instalación' })
  } else if (d.value === null || (d.value <= 0 && d.discount_type !== 'fixed_price')) {
    ctx.addIssue({ path: ['value'], code: 'custom', message: 'Indica el valor del descuento' })
  } else if (d.discount_type === 'percent' && d.value > 100) {
    ctx.addIssue({ path: ['value'], code: 'custom', message: 'El porcentaje no puede pasar de 100' })
  }
  if (d.valid_from && d.valid_to && d.valid_to < d.valid_from) {
    ctx.addIssue({ path: ['valid_to'], code: 'custom', message: 'Es anterior a la fecha inicial' })
  }
})

type FormData = z.infer<typeof schema>

const EMPTY: FormData = {
  name: '', description: null, code: null, discount_type: 'percent', value: 50, duration_months: 3,
  applies_to: 'plan', valid_from: null, valid_to: null, eligibility: 'new_clients', commitment_months: null,
  stackable: false, max_redemptions: null, active: true, plan_ids: [],
}

type Filter = 'all' | 'available' | 'inactive'

export function PromotionsPage() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Promotion | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Promotion | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')

  const { data: promotions = [], isLoading } = useQuery<Promotion[]>({
    queryKey: ['promotions'],
    queryFn: async () => (await api.get('/promotions')).data,
  })
  const { data: plans = [] } = useQuery<PlanOption[]>({
    queryKey: ['plans'],
    queryFn: async () => (await api.get('/plans')).data,
  })
  const planName = (id: string) => plans.find((p) => p.id === id)?.name ?? '—'

  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema) as unknown as Resolver<FormData>,
  })

  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const body = { ...data, value: data.discount_type === 'free_months' ? null : data.value }
      if (editing) await api.put(`/promotions/${editing.id}`, body)
      else await api.post('/promotions', body)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['promotions'] })
      setDialogOpen(false)
    },
    onError: (err) => setErrorMessage(apiError(err, 'Error al guardar la promoción')),
  })

  const remove = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/promotions/${id}`) },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['promotions'] })
      setConfirmDelete(null)
    },
    onError: (err) => setDeleteError(apiError(err, 'No se pudo eliminar')),
  })

  const open = (p: Promotion | null) => {
    setEditing(p)
    setErrorMessage(null)
    reset(p ? {
      name: p.name, description: p.description, code: p.code, discount_type: p.discount_type, value: p.value,
      duration_months: p.duration_months, applies_to: p.applies_to, valid_from: p.valid_from, valid_to: p.valid_to,
      eligibility: p.eligibility, commitment_months: p.commitment_months, stackable: p.stackable,
      max_redemptions: p.max_redemptions, active: p.active, plan_ids: p.plan_ids,
    } : EMPTY)
    setDialogOpen(true)
  }

  const w = watch()
  const selectedPlans = w.plan_ids ?? []
  const togglePlan = (id: string) => setValue(
    'plan_ids',
    selectedPlans.includes(id) ? selectedPlans.filter((x) => x !== id) : [...selectedPlans, id],
    { shouldDirty: true },
  )
  const appliesToPlan = w.applies_to === 'plan' || w.applies_to === 'all'

  const counts = {
    all: promotions.length,
    available: promotions.filter((p) => p.available).length,
    inactive: promotions.filter((p) => !p.available).length,
  }
  const visible = promotions.filter((p) => filter === 'all' || (filter === 'available' ? p.available : !p.available))

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64 gap-3 text-muted-foreground">
        <RefreshCw className="w-5 h-5 animate-spin" />
        <span>Cargando promociones...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <BadgePercent className="w-6 h-6 text-cyan-400" />
            Promociones
          </h1>
          <p className="text-xs text-muted-foreground mt-1">
            Descuentos por tiempo limitado. Por defecto no se combinan con otro descuento, salvo que la promoción lo permita.
          </p>
        </div>
        {isAdmin && (
          <button onClick={() => open(null)} className="btn-primary w-full sm:w-auto justify-center">
            <PlusCircle className="w-4 h-4" />
            Agregar promoción
          </button>
        )}
      </div>

      {promotions.length > 0 && (
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'Todas', count: counts.all },
            { value: 'available', label: 'Disponibles hoy', count: counts.available },
            { value: 'inactive', label: 'No disponibles', count: counts.inactive },
          ]}
        />
      )}

      {promotions.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <BadgePercent className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin promociones</h3>
          <p className="text-muted-foreground text-sm mb-6">Por ejemplo: "50 % por 3 meses con permanencia de 12 meses".</p>
          {isAdmin && (
            <button onClick={() => open(null)} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primera promoción
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visible.map((p) => (
            <div key={p.id} className={`glass-card flex flex-col justify-between ${p.available ? '' : 'opacity-60'}`}>
              <div className="h-[3px] w-full bg-gradient-to-r from-pink-500 to-pink-400/40" />
              <div className="p-5 space-y-3 flex-1">
                <div>
                  <h3 className="text-base font-semibold text-foreground truncate">{p.name}</h3>
                  <div className="flex flex-wrap gap-1 mt-1">
                    <Badge tone={p.available ? 'green' : 'slate'}>{p.available ? 'Disponible' : p.active ? 'Fuera de vigencia o sin cupo' : 'Inactiva'}</Badge>
                    <Badge tone="blue">{APPLIES_LABELS[p.applies_to]}</Badge>
                    {p.stackable && <Badge tone="purple">Combinable</Badge>}
                    {p.code && <Badge tone="amber">{p.code}</Badge>}
                  </div>
                </div>
                <p className="text-lg font-bold text-pink-400">{describeDiscount(p)}</p>
                {p.description && <p className="text-xs text-muted-foreground line-clamp-2">{p.description}</p>}
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <p className="flex items-center gap-1.5"><Ticket className="w-3.5 h-3.5" />{ELIGIBILITY_LABELS[p.eligibility]}
                    {p.max_redemptions ? ` · ${p.redemptions}/${p.max_redemptions} usadas` : p.redemptions ? ` · ${p.redemptions} usadas` : ''}
                  </p>
                  {(p.valid_from || p.valid_to) && (
                    <p className="flex items-center gap-1.5"><CalendarRange className="w-3.5 h-3.5" />
                      Se contrata {p.valid_from ? `desde ${formatDate(p.valid_from)}` : ''} {p.valid_to ? `hasta ${formatDate(p.valid_to)}` : ''}
                    </p>
                  )}
                  {p.commitment_months && (
                    <p className="flex items-center gap-1.5"><CalendarClock className="w-3.5 h-3.5" />Exige permanencia de {p.commitment_months} meses</p>
                  )}
                  {(p.applies_to === 'plan' || p.applies_to === 'all') && (
                    <p>Planes: {p.plan_ids.length ? p.plan_ids.map(planName).join(', ') : 'todos'}</p>
                  )}
                </div>
              </div>
              {isAdmin && (
                <div className="flex justify-end gap-2 border-t border-border/50 px-5 py-3">
                  <button onClick={() => open(p)} className="btn-secondary py-1.5 px-3 text-xs"><Edit2 className="w-3.5 h-3.5" />Editar</button>
                  <button onClick={() => { setConfirmDelete(p); setDeleteError(null) }} className="btn-destructive py-1.5 px-3 text-xs"><Trash2 className="w-3.5 h-3.5" />Eliminar</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {dialogOpen && (
        <Modal title={editing ? `Editar: ${editing.name}` : 'Agregar promoción'} onClose={() => setDialogOpen(false)}>
          <form onSubmit={handleSubmit((d) => save.mutate(d))} className="p-5 space-y-4">
            <ErrorBox message={errorMessage} />
            {editing && editing.redemptions > 0 && (
              <p className="rounded-lg border border-brand-500/20 bg-brand-500/5 p-3 text-[11px] text-muted-foreground">
                Los clientes que ya tienen esta promoción conservan las condiciones con que la contrataron.
              </p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Nombre *" error={errors.name?.message}>
                <input {...register('name')} placeholder="Navidad 2026" className="input-field" />
              </Field>
              <Field label="Código" error={errors.code?.message} hint="Opcional, para buscarla rápido al registrar.">
                <input {...register('code')} placeholder="NAVIDAD26" className="input-field font-mono uppercase" />
              </Field>
              <Field label="Descripción" className="md:col-span-2">
                <textarea {...register('description')} rows={2} className="input-field resize-none py-2 text-sm" />
              </Field>

              <Field label="Tipo de descuento">
                <select {...register('discount_type')} className="input-field text-sm cursor-pointer">
                  <option value="percent">Porcentaje</option>
                  <option value="fixed_amount">Monto a restar</option>
                  <option value="fixed_price">Precio fijo</option>
                  <option value="free_months">Meses gratis</option>
                </select>
              </Field>
              {w.discount_type !== 'free_months' ? (
                <Field
                  label={w.discount_type === 'percent' ? 'Porcentaje (%) *' : w.discount_type === 'fixed_amount' ? 'Monto a restar ($) *' : 'Precio que paga ($) *'}
                  error={errors.value?.message}
                >
                  <input type="number" step="0.01" {...register('value')} className="input-field font-mono text-sm" />
                </Field>
              ) : <div />}
              <Field
                label={w.discount_type === 'free_months' ? 'Meses gratis *' : 'Duración (meses)'}
                error={errors.duration_months?.message}
                hint={w.discount_type === 'free_months' ? undefined : 'Cuántas facturas lleva el descuento. Vacío: permanente.'}
              >
                <input type="number" min={1} max={60} {...register('duration_months')} className="input-field font-mono text-sm" placeholder="Permanente" />
              </Field>
              <Field label="Aplica a" error={errors.applies_to?.message}>
                <select {...register('applies_to')} className="input-field text-sm cursor-pointer">
                  <option value="plan">Plan de internet</option>
                  <option value="services">Servicios adicionales</option>
                  <option value="installation">Instalación</option>
                  <option value="all">Todo</option>
                </select>
              </Field>

              <Field label="Se puede contratar desde">
                <input type="date" {...register('valid_from')} className="input-field text-sm" />
              </Field>
              <Field label="Hasta" error={errors.valid_to?.message}>
                <input type="date" {...register('valid_to')} className="input-field text-sm" />
              </Field>
              <Field label="Para">
                <select {...register('eligibility')} className="input-field text-sm cursor-pointer">
                  <option value="new_clients">Clientes nuevos</option>
                  <option value="existing_clients">Clientes actuales</option>
                  <option value="all">Todos los clientes</option>
                </select>
              </Field>
              <Field label="Cupo máximo" error={errors.max_redemptions?.message} hint="Vacío: sin límite.">
                <input type="number" min={1} {...register('max_redemptions')} className="input-field font-mono text-sm" placeholder="Sin límite" />
              </Field>
              <Field
                label="Permanencia exigida (meses)"
                error={errors.commitment_months?.message}
                hint="Si se retira antes, se recupera la parte del descuento que falta amortizar."
                className="md:col-span-2"
              >
                <input type="number" min={1} max={60} {...register('commitment_months')} className="input-field font-mono text-sm" placeholder="Sin permanencia" />
              </Field>

              {appliesToPlan && (
                <div className="md:col-span-2">
                  <p className="text-xs font-medium text-foreground mb-1.5">Planes donde aplica</p>
                  <p className="text-[10px] text-muted-foreground mb-2">Sin selección: aplica a todos los planes.</p>
                  <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                    {plans.filter((p) => p.status !== 'discontinued' || selectedPlans.includes(p.id)).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => togglePlan(p.id)}
                        className={`text-xs px-2.5 py-1 rounded-full border cursor-pointer ${selectedPlans.includes(p.id)
                          ? 'border-pink-500/50 bg-pink-500/10 text-pink-400' : 'border-border text-muted-foreground hover:text-foreground'}`}
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2">
                <Checkbox {...register('stackable')} label="Combinable" hint="Se puede sumar a otro descuento del cliente." />
                <Checkbox {...register('active')} label="Activa" />
              </div>
            </div>
            <p className="rounded-lg border border-border/50 p-3 text-xs">
              <span className="text-muted-foreground">Resumen: </span>
              <span className="text-foreground font-medium">{describeDiscount({ discount_type: w.discount_type, value: w.value ?? 0, duration_months: w.duration_months ?? null })}</span>
              {w.commitment_months ? <span className="text-muted-foreground"> · permanencia de {w.commitment_months} meses</span> : null}
            </p>
            <FormActions pending={save.isPending} submitLabel={editing ? 'Guardar cambios' : 'Agregar promoción'} onCancel={() => setDialogOpen(false)} />
          </form>
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDelete
          title="¿Eliminar promoción?"
          message={confirmDelete.redemptions > 0
            ? 'Ya se aplicó a clientes: no se puede eliminar. Desactívala para que no se ofrezca más.'
            : 'Esta acción no se puede deshacer.'}
          error={deleteError}
          pending={remove.isPending}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => remove.mutate(confirmDelete.id)}
        />
      )}
    </div>
  )
}
