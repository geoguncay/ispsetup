/**
 * Contrato del cliente (Fase 5): plan con su precio especial, permanencia con el cargo si se retira hoy e
 * instalaciones. Fijar precio especial y agregar, cambiar o anular una instalación es solo de administradores.
 */
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileSignature, Pencil, Plus, Tag, Wrench } from 'lucide-react'
import api from '@/services/api'
import { Empty, Section } from '../stats/chartKit'
import { Field, Footer, Shell } from './CollectionDialogs'
import { billingKey } from './useClientBilling'
import { errorText, money } from './types'
import type { AddToast } from '../types'
import type { InstallationTypeOption } from '../../form/signupTerms'

interface Benefit {
  kind: 'installation' | 'promotion'
  name: string
  start: string
  end: string
  months: number
  received: number
  mode: string
  fee_today: number
}

export interface ClientInstallation {
  id: string
  name: string
  mode: 'paid' | 'free_commitment'
  list_price: number
  charged_amount: number
  discount_amount: number
  price_includes_tax: boolean
  tax_rate: number
  installed_at: string
  commitment_months: number | null
  charge_mode: 'first_invoice' | 'separate_invoice'
  status: 'pending' | 'charged' | 'waived' | 'terminated_early'
  invoice_id: string | null
  waived_reason: string | null
  price_change_reason: string | null
  notes: string | null
  created_by_name: string | null
}

interface Contract {
  start: string | null
  end: string | null
  in_commitment: boolean
  months_remaining: number
  commitment_months: number | null
  current_month: number | null
  early_termination_fee: number
  benefits: Benefit[]
  plan: {
    plan_id: string
    name: string
    catalog_price: number
    price_includes_tax: boolean
    agreed_price: number | null
    price_locked_until: string | null
    monthly_amount: number
  } | null
  installations: ClientInstallation[]
}

const INSTALLATION_STATUS: Record<ClientInstallation['status'], { label: string; className: string }> = {
  pending: { label: 'Por facturar', className: 'text-amber-400' },
  charged: { label: 'Facturada', className: 'text-emerald-400' },
  waived: { label: 'Anulada', className: 'text-muted-foreground' },
  terminated_early: { label: 'Baja anticipada', className: 'text-rose-400' },
}

const dmy = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '—')
const contractKey = (id: string | undefined) => ['client-contract', id] as const
const plusMonths = (months: number) => {
  const d = new Date()
  d.setMonth(d.getMonth() + months)
  return d.toISOString().slice(0, 10)
}

type Dialog =
  | { kind: 'price' }
  | { kind: 'clear-price' }
  | { kind: 'add-installation' }
  | { kind: 'edit-installation'; inst: ClientInstallation }
  | { kind: 'waive-installation'; inst: ClientInstallation }

export function ContractCard({ clientId, isAdmin, addToast }: { clientId: string | undefined; isAdmin: boolean; addToast: AddToast }) {
  const queryClient = useQueryClient()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const contract = useQuery<Contract>({
    queryKey: contractKey(clientId),
    queryFn: async () => (await api.get(`/clients/${clientId}/contract`)).data,
    enabled: !!clientId,
  })
  const done = (message: string) => {
    queryClient.invalidateQueries({ queryKey: contractKey(clientId) })
    queryClient.invalidateQueries({ queryKey: billingKey(clientId) })
    addToast(message, 'success')
    setDialog(null)
  }

  const data = contract.data
  const plan = data?.plan
  const installations = (data?.installations ?? []).filter((i) => i.status !== 'waived')
  const progress = data?.commitment_months && data.current_month ? (data.current_month / data.commitment_months) * 100 : 0

  return (
    <Section
      title="Contrato"
      subtitle="Precio pactado, permanencia e instalación."
      actions={isAdmin ? (
        <button type="button" onClick={() => setDialog({ kind: 'add-installation' })} className="btn-secondary text-xs">
          <Plus className="h-3.5 w-3.5" /> Agregar instalación
        </button>
      ) : undefined}
    >
      {contract.isLoading ? (
        <Empty>Cargando…</Empty>
      ) : contract.isError || !data ? (
        <Empty>No se pudo cargar el contrato.</Empty>
      ) : (
        <div className="space-y-4 text-xs">
          {/* Plan y precio especial */}
          {plan ? (
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium text-foreground">
                  <Tag className="mr-1 inline h-3.5 w-3.5 text-brand-400" />
                  {plan.name} · {money(plan.monthly_amount)}/mes
                </p>
                {plan.agreed_price !== null ? (
                  <p className="text-amber-400">
                    Precio especial {money(plan.agreed_price)} (catálogo {money(plan.catalog_price)}) hasta {dmy(plan.price_locked_until)}
                  </p>
                ) : (
                  <p className="text-muted-foreground">Precio del catálogo</p>
                )}
              </div>
              {isAdmin && (
                <div className="flex shrink-0 gap-1">
                  <button type="button" onClick={() => setDialog({ kind: 'price' })}
                    className="rounded px-2 py-1 text-brand-400 hover:bg-brand-500/10">
                    {plan.agreed_price !== null ? 'Cambiar precio' : 'Precio especial'}
                  </button>
                  {plan.agreed_price !== null && (
                    <button type="button" onClick={() => setDialog({ kind: 'clear-price' })}
                      className="rounded px-2 py-1 text-rose-400 hover:bg-rose-500/10">Quitar</button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">Sin plan activo.</p>
          )}

          {/* Permanencia */}
          <div className="rounded-lg border border-border/40 bg-secondary/10 p-3">
            {data.in_commitment && data.end ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium text-foreground">
                    <FileSignature className="mr-1 inline h-3.5 w-3.5 text-amber-400" />
                    Permanencia {data.current_month ? `· mes ${data.current_month} de ${data.commitment_months}` : `de ${data.commitment_months} meses (aún no empieza)`}
                  </p>
                  <span className="text-muted-foreground">hasta {dmy(data.end)}</span>
                </div>
                {data.current_month !== null && (
                  <div className="my-2 h-1.5 overflow-hidden rounded bg-secondary/40">
                    <div className="h-full bg-amber-400/80" style={{ width: `${progress}%` }} />
                  </div>
                )}
                <p className="text-foreground">
                  Cargo si se retira hoy: <span className="font-mono font-semibold text-rose-400">{money(data.early_termination_fee)}</span>
                </p>
                <ul className="mt-1 space-y-0.5 text-muted-foreground">
                  {data.benefits.filter((b) => b.fee_today > 0).map((b, i) => (
                    <li key={i} className="flex justify-between gap-2">
                      <span>{b.kind === 'installation' ? 'Instalación' : 'Promoción'} «{b.name}» · recibido {money(b.received)}</span>
                      <span className="font-mono">{money(b.fee_today)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-muted-foreground">Sin permanencia: si se retira hoy no hay cargo por cancelación.</p>
            )}
          </div>

          {/* Instalaciones */}
          {installations.length === 0 ? (
            <p className="text-muted-foreground">Sin instalación registrada.</p>
          ) : (
            <ul className="divide-y divide-border/30">
              {installations.map((inst) => {
                const st = INSTALLATION_STATUS[inst.status]
                return (
                  <li key={inst.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">
                        <Wrench className="mr-1 inline h-3.5 w-3.5 text-brand-400" />
                        {inst.name} ·{' '}
                        {inst.mode === 'free_commitment'
                          ? <>gratis <span className="text-muted-foreground">(ref. {money(inst.list_price)})</span></>
                          : money(inst.charged_amount)}
                        {' '}<span className={st.className}>· {st.label}</span>
                      </p>
                      <p className="text-muted-foreground">
                        Instalada el {dmy(inst.installed_at)}
                        {inst.commitment_months ? ` · permanencia ${inst.commitment_months} meses` : ''}
                        {inst.mode === 'paid' ? ` · ${inst.charge_mode === 'separate_invoice' ? 'factura aparte' : 'en la factura mensual'}` : ''}
                        {inst.price_change_reason ? ` · ${inst.price_change_reason}` : ''}
                      </p>
                    </div>
                    {isAdmin && inst.status !== 'terminated_early' && (
                      <div className="flex shrink-0 gap-1">
                        <button type="button" onClick={() => setDialog({ kind: 'edit-installation', inst })}
                          className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Editar instalación">
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {inst.status === 'pending' && (
                          <button type="button" onClick={() => setDialog({ kind: 'waive-installation', inst })}
                            className="rounded px-2 py-1 text-rose-400 hover:bg-rose-500/10">Anular</button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {clientId && dialog?.kind === 'price' && plan && (
        <PriceDialog clientId={clientId} plan={plan} onClose={() => setDialog(null)} onDone={done} />
      )}
      {clientId && dialog?.kind === 'clear-price' && (
        <ReasonDialog
          title="Quitar precio especial" label="Quitar" url={`/clients/${clientId}/agreed-price/clear`}
          hint="Desde la próxima factura se cobra el precio del catálogo."
          onClose={() => setDialog(null)} onDone={() => done('Precio especial quitado')}
        />
      )}
      {clientId && dialog?.kind === 'waive-installation' && (
        <ReasonDialog
          title={`Anular «${dialog.inst.name}»`} label="Anular" url={`/clients/${clientId}/installations/${dialog.inst.id}/waive`}
          hint="No se cobrará y deja de contar para la permanencia."
          onClose={() => setDialog(null)} onDone={() => done('Instalación anulada')}
        />
      )}
      {clientId && (dialog?.kind === 'add-installation' || dialog?.kind === 'edit-installation') && (
        <InstallationDialog
          clientId={clientId} inst={dialog.kind === 'edit-installation' ? dialog.inst : null}
          onClose={() => setDialog(null)} onDone={done}
        />
      )}
    </Section>
  )
}

function PriceDialog({ clientId, plan, onClose, onDone }: {
  clientId: string; plan: NonNullable<Contract['plan']>; onClose: () => void; onDone: (m: string) => void
}) {
  const [price, setPrice] = useState(plan.agreed_price !== null ? String(plan.agreed_price) : '')
  const [until, setUntil] = useState(plan.price_locked_until ?? plusMonths(12))
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: async () => api.put(`/clients/${clientId}/agreed-price`, { agreed_price: Number(price), until, reason: reason.trim() }),
    onSuccess: () => onDone('Precio especial guardado'),
    onError: (err) => setError(errorText(err, 'No se pudo guardar el precio especial')),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (price === '' || Number(price) < 0) return setError('Indica el precio.')
    if (!until) return setError('Indica hasta cuándo rige.')
    if (reason.trim().length < 3) return setError('Indica el motivo.')
    mutation.mutate()
  }
  return (
    <Shell title="Precio especial" icon={<Tag className="h-5 w-5 text-brand-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-xs text-muted-foreground">
          {plan.name}: catálogo {money(plan.catalog_price)} {plan.price_includes_tax ? '(IVA incluido)' : '(más IVA)'}.
          Rige desde la próxima factura; al llegar la fecha vuelve al precio del catálogo.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Precio ${plan.price_includes_tax ? 'con IVA' : 'sin IVA'} ($)`}>
            <input type="number" min={0} step="0.01" className="input-field font-mono" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <Field label="Hasta">
            <input type="date" className="input-field" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        </div>
        <Field label="Motivo">
          <input className="input-field" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Cliente corporativo, convenio…" />
        </Field>
        <Footer pending={mutation.isPending} error={error} label="Guardar" onClose={onClose} />
      </form>
    </Shell>
  )
}

function ReasonDialog({ title, label, hint, url, onClose, onDone }: {
  title: string; label: string; hint: string; url: string; onClose: () => void; onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: async () => api.post(url, { reason: reason.trim() }),
    onSuccess: onDone,
    onError: (err) => setError(errorText(err, 'No se pudo completar la acción')),
  })
  return (
    <Shell title={title} icon={<FileSignature className="h-5 w-5 text-rose-400" />} onClose={onClose}>
      <form
        onSubmit={(e) => { e.preventDefault(); if (reason.trim().length < 3) { setError('Indica el motivo.'); return } mutation.mutate() }}
        className="space-y-4"
      >
        <p className="text-xs text-muted-foreground">{hint}</p>
        <Field label="Motivo">
          <input className="input-field" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Footer pending={mutation.isPending} error={error} label={label} onClose={onClose} />
      </form>
    </Shell>
  )
}

function InstallationDialog({ clientId, inst, onClose, onDone }: {
  clientId: string; inst: ClientInstallation | null; onClose: () => void; onDone: (m: string) => void
}) {
  const types = useQuery<InstallationTypeOption[]>({
    queryKey: ['installation-types'],
    queryFn: async () => (await api.get('/installation-types')).data,
    enabled: !inst,
  })
  const pending = !inst || inst.status === 'pending'
  // El monto se edita en los términos del catálogo (con o sin IVA), como en el alta.
  const catalogAmount = (i: ClientInstallation) =>
    i.price_includes_tax ? i.charged_amount : Math.round((i.charged_amount / (1 + i.tax_rate / 100)) * 100) / 100
  const [form, setForm] = useState({
    installation_type_id: '',
    charged_amount: inst && inst.mode === 'paid' ? String(catalogAmount(inst)) : '',
    charge_mode: inst?.charge_mode ?? 'first_invoice',
    installed_at: inst?.installed_at ?? new Date().toISOString().slice(0, 10),
    price_change_reason: inst?.price_change_reason ?? '',
    reason: '',
    notes: inst?.notes ?? '',
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const itype = inst ? null : (types.data ?? []).find((t) => t.id === form.installation_type_id) ?? null
  const mode = inst?.mode ?? itype?.mode
  const dateChanged = !!inst && form.installed_at !== inst.installed_at

  const mutation = useMutation({
    mutationFn: async () => {
      const amount = mode === 'paid' && form.charged_amount !== '' ? Number(form.charged_amount) : null
      if (!inst) {
        return api.post(`/clients/${clientId}/installations`, {
          installation_type_id: form.installation_type_id, charged_amount: amount, charge_mode: form.charge_mode,
          installed_at: form.installed_at, price_change_reason: form.price_change_reason.trim() || null,
          notes: form.notes.trim() || null,
        })
      }
      const body: Record<string, unknown> = { notes: form.notes.trim() || null }
      if (dateChanged) Object.assign(body, { installed_at: form.installed_at, reason: form.reason.trim() })
      if (pending && mode === 'paid') {
        if (amount !== null && Math.abs(amount - catalogAmount(inst)) >= 0.005) {
          Object.assign(body, { charged_amount: amount, price_change_reason: form.price_change_reason.trim() || null })
        }
        if (form.charge_mode !== inst.charge_mode) body.charge_mode = form.charge_mode
      }
      return api.patch(`/clients/${clientId}/installations/${inst.id}`, body)
    },
    onSuccess: () => onDone(inst ? 'Instalación actualizada' : 'Instalación agregada'),
    onError: (err) => setError(errorText(err, 'No se pudo guardar la instalación')),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!inst && !form.installation_type_id) return setError('Elige el tipo de instalación.')
    if (dateChanged && form.reason.trim().length < 3) return setError('Indica el motivo del cambio de fecha.')
    mutation.mutate()
  }

  return (
    <Shell title={inst ? `Instalación «${inst.name}»` : 'Agregar instalación'} icon={<Wrench className="h-5 w-5 text-brand-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!inst && (
          <Field label="Tipo" hint="Reinstalación, mudanza o una instalación que faltó en el alta.">
            <select className="input-field" value={form.installation_type_id} onChange={(e) => set({ installation_type_id: e.target.value, charged_amount: '' })}>
              <option value="">{types.isLoading ? 'Cargando…' : 'Elegir…'}</option>
              {(types.data ?? []).filter((t) => t.active).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.mode === 'free_commitment' ? `gratis (ref. ${money(t.price)})` : money(t.price)}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Fecha de instalación" hint={inst?.commitment_months ? 'La permanencia cuenta desde esta fecha.' : undefined}>
          <input type="date" className="input-field" max={new Date().toISOString().slice(0, 10)} value={form.installed_at} onChange={(e) => set({ installed_at: e.target.value })} />
        </Field>
        {dateChanged && (
          <Field label="Motivo del cambio de fecha">
            <input className="input-field" maxLength={255} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
          </Field>
        )}
        {mode === 'paid' && pending && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Monto ($)">
              <input type="number" min={0} step="0.01" className="input-field font-mono" value={form.charged_amount}
                placeholder={itype ? Number(itype.price).toFixed(2) : ''} onChange={(e) => set({ charged_amount: e.target.value })} />
            </Field>
            <Field label="Cobro">
              <select className="input-field" value={form.charge_mode} onChange={(e) => set({ charge_mode: e.target.value as ClientInstallation['charge_mode'] })}>
                <option value="first_invoice">En la factura mensual</option>
                <option value="separate_invoice">Factura aparte (ahora)</option>
              </select>
            </Field>
            <div className="col-span-2">
              <Field label="Motivo si cambias el monto">
                <input className="input-field" maxLength={255} value={form.price_change_reason} onChange={(e) => set({ price_change_reason: e.target.value })} />
              </Field>
            </div>
          </div>
        )}
        {inst && !pending && (
          <p className="text-[11px] text-muted-foreground">Ya se facturó: solo se puede corregir la fecha y las notas.</p>
        )}
        <Field label="Notas">
          <input className="input-field" maxLength={255} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        <Footer pending={mutation.isPending} error={error} label="Guardar" onClose={onClose} />
      </form>
    </Shell>
  )
}
