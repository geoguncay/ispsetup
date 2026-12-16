/**
 * Descuentos del cliente (promociones, manuales y de ley) y cargos pendientes (reconexión), en la pestaña
 * Facturación. Aplicar, cancelar y exonerar es solo de administradores.
 */
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgePercent, Ban, Plus } from 'lucide-react'
import api from '@/services/api'
import { Empty, Section } from '../stats/chartKit'
import { Field, Footer, Shell } from './CollectionDialogs'
import { billingKey } from './useClientBilling'
import { errorText, money } from './types'
import type { AddToast } from '../types'

type DiscountType = 'percent' | 'fixed_amount' | 'fixed_price' | 'free_months'

export interface ClientDiscount {
  id: string
  promotion_id: string | null
  source: 'promotion' | 'manual' | 'legal'
  name: string
  discount_type: DiscountType
  value: number | null
  applies_to: 'plan' | 'services' | 'installation' | 'all'
  stackable: boolean
  start_period: string
  cycles_total: number | null
  cycles_applied: number
  end_date: string | null
  status: 'active' | 'finished' | 'cancelled' | 'lost'
  reason: string | null
  created_by_name: string | null
  created_at: string
  ended_at: string | null
  end_reason: string | null
}

interface ClientCharge {
  id: string
  kind: string
  description: string
  amount: number
  status: 'pending' | 'billed' | 'waived'
  waive_reason: string | null
  created_at: string
}

interface PromotionOption {
  id: string
  name: string
  discount_type: DiscountType
  value: number | null
  duration_months: number | null
  available: boolean
  stackable: boolean
}

const SOURCE_LABELS = { promotion: 'Promoción', manual: 'Manual', legal: 'De ley' } as const
const STATUS_LABELS = { active: 'Activo', finished: 'Terminado', cancelled: 'Cancelado', lost: 'Perdido' } as const
const SCOPE_LABELS = { plan: 'plan', services: 'servicios', installation: 'instalación', all: 'todo' } as const

function describeDiscount(d: { discount_type: DiscountType; value: number | null }): string {
  switch (d.discount_type) {
    case 'percent': return `${d.value ?? 0} %`
    case 'fixed_amount': return `−${money(d.value ?? 0)}`
    case 'fixed_price': return `precio ${money(d.value ?? 0)}`
    default: return 'sin costo'
  }
}

function cycles(d: ClientDiscount): string {
  if (d.cycles_total) return `${d.cycles_applied}/${d.cycles_total} facturas`
  if (d.end_date) return `hasta ${d.end_date.split('-').reverse().join('/')}`
  return `${d.cycles_applied} facturas · sin límite`
}

const discountsKey = (id: string | undefined) => ['client-discounts', id] as const

export function DiscountsCard({ clientId, isAdmin, addToast }: { clientId: string | undefined; isAdmin: boolean; addToast: AddToast }) {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [ending, setEnding] = useState<{ kind: 'discount' | 'charge'; id: string; name: string } | null>(null)
  const [showHistory, setShowHistory] = useState(false)

  const discounts = useQuery<ClientDiscount[]>({
    queryKey: [...discountsKey(clientId), 'discounts'],
    queryFn: async () => (await api.get(`/clients/${clientId}/discounts`)).data,
    enabled: !!clientId,
  })
  const charges = useQuery<ClientCharge[]>({
    queryKey: [...discountsKey(clientId), 'charges'],
    queryFn: async () => (await api.get(`/clients/${clientId}/charges`)).data,
    enabled: !!clientId,
  })

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: discountsKey(clientId) })
    queryClient.invalidateQueries({ queryKey: billingKey(clientId) })
  }

  const active = (discounts.data ?? []).filter((d) => d.status === 'active')
  const history = (discounts.data ?? []).filter((d) => d.status !== 'active')
  const pending = (charges.data ?? []).filter((c) => c.status === 'pending')

  return (
    <Section
      title="Descuentos y cargos"
      subtitle="Se aplican en la próxima factura mensual, en la línea del plan o del servicio."
      actions={isAdmin ? (
        <button type="button" onClick={() => setAdding(true)} className="btn-secondary text-xs">
          <Plus className="h-3.5 w-3.5" /> Agregar descuento
        </button>
      ) : undefined}
    >
      {discounts.isLoading ? (
        <Empty>Cargando…</Empty>
      ) : active.length === 0 && pending.length === 0 ? (
        <Empty>Sin descuentos activos ni cargos pendientes.</Empty>
      ) : (
        <ul className="divide-y divide-border/30 text-xs">
          {active.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  <BadgePercent className="mr-1 inline h-3.5 w-3.5 text-emerald-400" />
                  {d.name} · {describeDiscount(d)} al {SCOPE_LABELS[d.applies_to]}
                </p>
                <p className="text-muted-foreground">
                  {SOURCE_LABELS[d.source]} · desde {d.start_period} · {cycles(d)}
                  {d.stackable ? ' · combinable' : ''}{d.reason ? ` · ${d.reason}` : ''}
                </p>
              </div>
              {isAdmin && (
                <button type="button" onClick={() => setEnding({ kind: 'discount', id: d.id, name: d.name })}
                  className="shrink-0 rounded px-2 py-1 text-rose-400 hover:bg-rose-500/10">
                  Cancelar
                </button>
              )}
            </li>
          ))}
          {pending.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 py-2">
              <div>
                <p className="font-medium text-foreground">{c.description} · {money(c.amount)}</p>
                <p className="text-muted-foreground">Pendiente: se suma a la próxima factura mensual</p>
              </div>
              {isAdmin && (
                <button type="button" onClick={() => setEnding({ kind: 'charge', id: c.id, name: c.description })}
                  className="shrink-0 rounded px-2 py-1 text-amber-400 hover:bg-amber-500/10">
                  Exonerar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {history.length > 0 && (
        <div className="text-xs">
          <button type="button" onClick={() => setShowHistory((v) => !v)} className="text-muted-foreground hover:text-foreground">
            {showHistory ? 'Ocultar historial' : `Ver historial (${history.length})`}
          </button>
          {showHistory && (
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {history.map((d) => (
                <li key={d.id}>
                  {d.name} · {describeDiscount(d)} · {STATUS_LABELS[d.status]} ({cycles(d)})
                  {d.end_reason ? ` · ${d.end_reason}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {adding && clientId && (
        <AddDiscountDialog
          clientId={clientId}
          onClose={() => setAdding(false)}
          onDone={(name) => { refresh(); addToast(`Descuento «${name}» aplicado`, 'success') }}
        />
      )}
      {ending && clientId && (
        <EndDialog
          target={ending}
          clientId={clientId}
          onClose={() => setEnding(null)}
          onDone={(message) => { refresh(); addToast(message, 'success') }}
        />
      )}
    </Section>
  )
}

function AddDiscountDialog({ clientId, onClose, onDone }: { clientId: string; onClose: () => void; onDone: (name: string) => void }) {
  const [mode, setMode] = useState<'promotion' | 'manual'>('promotion')
  const [promotionId, setPromotionId] = useState('')
  const [form, setForm] = useState({
    source: 'manual' as 'manual' | 'legal', name: '', discount_type: 'percent' as DiscountType, value: '',
    applies_to: 'plan' as 'plan' | 'services' | 'all', cycles_total: '', stackable: false, reason: '',
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))

  const promotions = useQuery<PromotionOption[]>({
    queryKey: ['promotions'],
    queryFn: async () => (await api.get('/promotions')).data,
  })
  const available = (promotions.data ?? []).filter((p) => p.available)

  const mutation = useMutation({
    mutationFn: async () => {
      const body = mode === 'promotion'
        ? { promotion_id: promotionId, reason: form.reason || undefined }
        : {
            source: form.source, name: form.name.trim(), discount_type: form.discount_type,
            value: form.discount_type === 'free_months' ? null : Number(form.value),
            applies_to: form.applies_to, cycles_total: form.cycles_total ? Number(form.cycles_total) : null,
            stackable: form.stackable, reason: form.reason.trim(),
          }
      return (await api.post(`/clients/${clientId}/discounts`, body)).data as ClientDiscount
    },
    onSuccess: (d) => { onDone(d.name); onClose() },
    onError: (err) => setError(errorText(err, 'No se pudo aplicar el descuento')),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (mode === 'promotion' && !promotionId) return setError('Elige una promoción.')
    if (mode === 'manual') {
      if (form.name.trim().length < 2) return setError('Indica el nombre del descuento.')
      if (form.discount_type === 'free_months' ? !form.cycles_total : !form.value) return setError('Indica el valor y la duración.')
      if (form.reason.trim().length < 3) return setError('Indica el motivo.')
    }
    mutation.mutate()
  }

  const valueLabel = form.discount_type === 'percent' ? 'Porcentaje (%)' : form.discount_type === 'fixed_price' ? 'Precio final ($)' : 'Monto ($)'

  return (
    <Shell title="Agregar descuento" icon={<BadgePercent className="h-5 w-5 text-brand-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-2 text-xs">
          {(['promotion', 'manual'] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`rounded border px-3 py-2 ${mode === m ? 'border-brand-500 bg-brand-500/10 text-foreground' : 'border-border text-muted-foreground'}`}>
              {m === 'promotion' ? 'Promoción' : 'Manual o de ley'}
            </button>
          ))}
        </div>

        {mode === 'promotion' ? (
          <Field label="Promoción" hint="Se copian sus condiciones: editar la promoción después no cambia lo pactado.">
            <select value={promotionId} onChange={(e) => setPromotionId(e.target.value)} className="input-field">
              <option value="">{promotions.isLoading ? 'Cargando…' : available.length ? 'Elegir…' : 'No hay promociones vigentes'}</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {describeDiscount(p)}{p.duration_months ? ` · ${p.duration_months} meses` : ''}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Tipo">
                <select value={form.source} onChange={(e) => set({ source: e.target.value as 'manual' | 'legal' })} className="input-field">
                  <option value="manual">Manual</option>
                  <option value="legal">De ley</option>
                </select>
              </Field>
              <Field label="Nombre en la factura">
                <input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} className="input-field" placeholder="Compensación por falla" />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Descuento">
                <select value={form.discount_type} onChange={(e) => set({ discount_type: e.target.value as DiscountType })} className="input-field">
                  <option value="percent">Porcentaje</option>
                  <option value="fixed_amount">Monto fijo</option>
                  <option value="fixed_price">Precio fijo</option>
                  <option value="free_months">Meses gratis</option>
                </select>
              </Field>
              {form.discount_type !== 'free_months' && (
                <Field label={valueLabel}>
                  <input type="number" min={0} step="0.01" value={form.value} onChange={(e) => set({ value: e.target.value })} className="input-field font-mono" />
                </Field>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Aplica a">
                <select value={form.applies_to} onChange={(e) => set({ applies_to: e.target.value as 'plan' | 'services' | 'all' })} className="input-field">
                  <option value="plan">Plan de internet</option>
                  <option value="services">Servicios adicionales</option>
                  <option value="all">Todo</option>
                </select>
              </Field>
              <Field label={form.discount_type === 'free_months' ? 'Meses gratis' : 'Facturas'} hint={form.discount_type === 'free_months' ? undefined : 'Vacío = sin límite'}>
                <input type="number" min={1} max={120} value={form.cycles_total} onChange={(e) => set({ cycles_total: e.target.value })} className="input-field font-mono" />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={form.stackable} onChange={(e) => set({ stackable: e.target.checked })} />
              Combinable con otros descuentos
            </label>
          </>
        )}

        <Field label={mode === 'manual' ? 'Motivo' : 'Nota (opcional)'}>
          <input value={form.reason} onChange={(e) => set({ reason: e.target.value })} maxLength={255} className="input-field"
            placeholder={mode === 'manual' ? 'Vecino del nodo, compensación, corporativo…' : ''} />
        </Field>
        <p className="text-[11px] text-muted-foreground">
          Empieza en la próxima factura sin emitir. Solo un descuento a la vez, salvo que todos sean combinables.
        </p>
        <Footer pending={mutation.isPending} error={error} label="Aplicar" onClose={onClose} />
      </form>
    </Shell>
  )
}

function EndDialog({ target, clientId, onClose, onDone }: {
  target: { kind: 'discount' | 'charge'; id: string; name: string }
  clientId: string
  onClose: () => void
  onDone: (message: string) => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const isDiscount = target.kind === 'discount'
  const mutation = useMutation({
    mutationFn: async () => {
      const url = isDiscount
        ? `/clients/${clientId}/discounts/${target.id}/cancel`
        : `/clients/${clientId}/charges/${target.id}/waive`
      await api.post(url, { reason: reason.trim() })
    },
    onSuccess: () => {
      onDone(isDiscount ? `Descuento «${target.name}» cancelado` : `${target.name} exonerado`)
      onClose()
    },
    onError: (err) => setError(errorText(err, 'No se pudo guardar')),
  })
  return (
    <Shell title={isDiscount ? 'Cancelar descuento' : 'Exonerar cargo'} icon={<Ban className="h-5 w-5 text-rose-400" />} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (reason.trim().length < 3) return setError('Indica el motivo.')
          mutation.mutate()
        }}
        className="space-y-4"
      >
        <p className="text-xs text-muted-foreground">
          {isDiscount
            ? `«${target.name}» deja de aplicarse desde la próxima factura. Las ya emitidas no cambian.`
            : `«${target.name}» no se cobrará en la próxima factura.`}
        </p>
        <Field label="Motivo">
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} className="input-field" autoFocus />
        </Field>
        <Footer pending={mutation.isPending} error={error} label={isDiscount ? 'Cancelar descuento' : 'Exonerar'} onClose={onClose} />
      </form>
    </Shell>
  )
}
