/**
 * «Dar de baja» (Fase 6): distinto de eliminar. Muestra la deuda, la permanencia con el cargo por cancelación,
 * la factura de cierre (días usados o pendientes) y los equipos por retirar. Exonerar o cambiar el cargo es solo
 * de administradores, con motivo.
 */
import { useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { UserX, X } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { errorText, money } from './billing/types'
import { billingKey } from './billing/useClientBilling'
import type { AddToast } from './types'

const TERMINATION_REASONS: Record<string, string> = {
  provider_change: 'Cambio de proveedor',
  moving: 'Mudanza',
  bad_service: 'Mal servicio',
  economic: 'Económico',
  other: 'Otro',
}

interface Preview {
  open_balance: number
  credit_balance: number
  early_termination_fee: number
  early_termination_tax_rate: number
  period_already_billed: boolean
  needs_router_cut: boolean
  contract: {
    in_commitment: boolean
    end: string | null
    months_remaining: number
    benefits: { kind: string; name: string; received: number; fee_today: number }[]
  }
  final_invoice: {
    period: string
    kind: string | null
    days_used: number
    days_in_period: number
    amount: number
    items: { description: string; amount: number }[]
  } | null
  equipment: { id: string; name: string; quantity: number; serial_number: string | null }[]
}

const dmy = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '—')
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function TerminateDialog({ clientId, clientName, onClose, addToast }: {
  clientId: string; clientName: string; onClose: () => void; addToast: AddToast
}) {
  const queryClient = useQueryClient()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [at, setAt] = useState(today())
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [override, setOverride] = useState(false)
  const [fee, setFee] = useState('0')
  const [feeReason, setFeeReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const preview = useQuery<Preview>({
    queryKey: ['client-termination-preview', clientId, at],
    queryFn: async () => (await api.get(`/clients/${clientId}/terminate/preview`, { params: { at } })).data,
    enabled: !!at,
    placeholderData: keepPreviousData,
    retry: false,
  })

  const mutation = useMutation({
    mutationFn: async () => api.post(`/clients/${clientId}/terminate`, {
      terminated_at: at, reason, notes: notes.trim() || null,
      fee: override ? Number(fee) : null, fee_reason: override ? feeReason.trim() : null,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client', clientId] })
      queryClient.invalidateQueries({ queryKey: ['clients'] })
      queryClient.invalidateQueries({ queryKey: ['client-contract', clientId] })
      queryClient.invalidateQueries({ queryKey: billingKey(clientId) })
      addToast(`«${clientName}» dado de baja`, 'success')
      onClose()
    },
    onError: (err) => setError(errorText(err, 'No se pudo dar de baja al cliente')),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!reason) return setError('Elige el motivo de la baja.')
    if (override && (fee === '' || Number(fee) < 0)) return setError('Indica el cargo a cobrar (0 para exonerar).')
    if (override && feeReason.trim().length < 3) return setError('Indica el motivo para exonerar o cambiar el cargo.')
    mutation.mutate()
  }

  const p = preview.data
  const charged = override ? Number(fee || 0) : p?.early_termination_fee ?? 0

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="glass-card mx-4 max-h-[90vh] w-full max-w-lg animate-fade-in overflow-y-auto p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-foreground">
            <UserX className="h-5 w-5 text-rose-400" /> Dar de baja
          </h3>
          <button onClick={onClose} aria-label="Cerrar" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <form onSubmit={submit} className="space-y-4 text-xs">
          <p className="text-muted-foreground">
            <span className="font-semibold text-foreground">{clientName}</span> queda retirado: se corta el servicio, sale de
            la facturación y la suspensión automáticas y conserva su historial y su deuda. No se puede deshacer desde el panel.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Fecha de baja</span>
              <input type="date" className="input-field" max={today()} value={at} onChange={(e) => setAt(e.target.value)} />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Motivo</span>
              <select className="input-field" value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">Elegir…</option>
                {Object.entries(TERMINATION_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
          </div>
          <label className="block space-y-1.5">
            <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Notas</span>
            <input className="input-field" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>

          {preview.isError ? (
            <div className="rounded border border-destructive/20 bg-destructive/10 p-3 text-destructive">
              {errorText(preview.error, 'No se pudo calcular la baja.')}
            </div>
          ) : !p ? (
            <p className="text-muted-foreground">Calculando…</p>
          ) : (
            <div className={`space-y-3 rounded-lg border border-border/40 bg-secondary/10 p-3 ${preview.isFetching ? 'opacity-60' : ''}`}>
              <Row label="Deuda pendiente" value={money(p.open_balance)} strong={p.open_balance > 0} />
              {p.credit_balance > 0 && <Row label="Saldo a favor" value={money(p.credit_balance)} />}

              <div>
                <p className="font-semibold text-foreground">Mes en curso</p>
                {p.final_invoice ? (
                  <>
                    <p className="text-muted-foreground">
                      {p.final_invoice.kind === 'final'
                        ? `El periodo ${p.final_invoice.period} ya está facturado (no se devuelve); se facturan los pendientes:`
                        : `Se facturan ${p.final_invoice.days_used} de ${p.final_invoice.days_in_period} días del periodo ${p.final_invoice.period}:`}
                    </p>
                    <ul className="mt-1 space-y-0.5 text-muted-foreground">
                      {p.final_invoice.items.map((i, k) => (
                        <li key={k} className="flex justify-between gap-2"><span className="truncate">{i.description}</span><span className="font-mono">{money(i.amount)}</span></li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {p.period_already_billed ? 'El periodo ya está facturado: no se devuelve nada.' : 'Nada que facturar.'}
                  </p>
                )}
              </div>

              <div>
                <p className="font-semibold text-foreground">Permanencia</p>
                {p.contract.in_commitment ? (
                  <>
                    <p className="text-muted-foreground">
                      Hasta {dmy(p.contract.end)} · faltan {p.contract.months_remaining} meses · IVA {p.early_termination_tax_rate} %
                    </p>
                    <ul className="mt-1 space-y-0.5 text-muted-foreground">
                      {p.contract.benefits.filter((b) => b.fee_today > 0).map((b, k) => (
                        <li key={k} className="flex justify-between gap-2">
                          <span>{b.kind === 'installation' ? 'Instalación' : 'Promoción'} «{b.name}»</span>
                          <span className="font-mono">{money(b.fee_today)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-muted-foreground">Sin permanencia: no hay cargo por cancelación.</p>
                )}
                <Row label="Cargo por cancelación" value={money(charged)} strong={charged > 0} />
                {isAdmin && p.early_termination_fee > 0 && (
                  <label className="mt-2 flex items-center gap-2 text-muted-foreground">
                    <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} className="accent-brand-500" />
                    Exonerar o cambiar el cargo
                  </label>
                )}
                {override && (
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <input type="number" min={0} step="0.01" className="input-field font-mono" value={fee} onChange={(e) => setFee(e.target.value)} aria-label="Cargo a cobrar" />
                    <input className="input-field col-span-2" maxLength={255} value={feeReason} onChange={(e) => setFeeReason(e.target.value)} placeholder="Motivo (queda en la auditoría)" />
                  </div>
                )}
              </div>

              {p.equipment.length > 0 && (
                <div>
                  <p className="font-semibold text-foreground">Equipos por retirar</p>
                  <ul className="text-muted-foreground">
                    {p.equipment.map((e) => <li key={e.id}>{e.quantity} × {e.name}{e.serial_number ? ` · S/N ${e.serial_number}` : ''}</li>)}
                  </ul>
                </div>
              )}
              {!p.needs_router_cut && <p className="text-muted-foreground">Ya está cortado por la suspensión.</p>}
            </div>
          )}

          {error && <div className="rounded border border-destructive/20 bg-destructive/10 p-3 text-destructive">{error}</div>}
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose} className="btn-secondary flex-1 justify-center">Cancelar</button>
            <button type="submit" disabled={mutation.isPending || !p} className="flex-1 justify-center rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50">
              {mutation.isPending ? 'Dando de baja…' : 'Dar de baja'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-mono ${strong ? 'font-semibold text-rose-400' : 'text-foreground'}`}>{value}</span>
    </div>
  )
}
