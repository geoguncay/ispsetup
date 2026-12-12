import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CalendarClock, HandCoins, ReceiptText, X } from 'lucide-react'
import { money } from './types'

const errorText = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
    ? String((err as { response: { data: { detail: unknown } } }).response.data.detail)
    : fallback

function Shell({ title, icon, onClose, children }: { title: string; icon: ReactNode; onClose: () => void; children: ReactNode }) {
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="glass-card mx-4 w-full max-w-md animate-fade-in p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-foreground">{icon}{title}</h3>
          <button onClick={onClose} aria-label="Cerrar" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  )
}

function Footer({ pending, error, label, onClose }: { pending: boolean; error: string | null; label: string; onClose: () => void }) {
  return (
    <>
      {error && <div className="rounded border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">{error}</div>}
      <div className="flex gap-3 pt-1">
        <button type="button" onClick={onClose} className="btn-secondary flex-1 justify-center">Cancelar</button>
        <button type="submit" disabled={pending} className="btn-primary flex-1 justify-center disabled:opacity-50">
          {pending ? 'Guardando…' : label}
        </button>
      </div>
    </>
  )
}

export type CreditTarget =
  | { mode: 'manual'; autoApply: boolean }
  | { mode: 'credit_note'; invoiceId: string; period: string; balanceDue: number }

/** Abono a favor manual o nota de crédito sobre una factura. */
export function CreditDialog({ target, onClose, onSubmit }: {
  target: CreditTarget
  onClose: () => void
  onSubmit: (amount: number, text: string) => Promise<unknown>
}) {
  const note = target.mode === 'credit_note'
  const [amount, setAmount] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const value = Number(amount)
    if (!(value > 0)) return setError('Ingrese un monto mayor que cero.')
    if (note && value > target.balanceDue + 0.005) return setError(`No puede superar el saldo de la factura (${money(target.balanceDue)}).`)
    if (text.trim().length < 3) return setError(note ? 'Indique el motivo del descuento.' : 'Indique el motivo del abono.')
    setPending(true)
    setError(null)
    try {
      await onSubmit(value, text.trim())
      onClose()
    } catch (err) {
      setError(errorText(err, 'No se pudo guardar.'))
    } finally {
      setPending(false)
    }
  }

  return (
    <Shell
      title={note ? `Nota de crédito · factura ${target.period}` : 'Abono a favor'}
      icon={note ? <ReceiptText className="h-5 w-5 text-violet-300" /> : <HandCoins className="h-5 w-5 text-sky-400" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        <p className="text-xs text-muted-foreground">
          {note
            ? `Descuento sobre esta factura. El cargo original queda en el estado de cuenta y la nota se aplica a su saldo (${money(target.balanceDue)}).`
            : target.autoApply
              ? 'Saldo a favor por bonificación o compensación. El cliente usa crédito automático: se aplicará ya a sus facturas abiertas.'
              : 'Saldo a favor por bonificación o compensación. Queda disponible hasta aplicarlo o hasta la próxima factura, según la configuración del cliente.'}
        </p>
        <Field label="Monto ($)">
          <input
            type="number" min="0.01" step="0.01" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)}
            className="input-field font-mono" placeholder={note ? money(target.balanceDue).slice(1) : '0.00'}
          />
        </Field>
        <Field label="Motivo">
          <input
            value={text} onChange={(e) => setText(e.target.value)} maxLength={200} className="input-field"
            placeholder={note ? 'Días sin servicio por avería' : 'Compensación por corte del 12/11'}
          />
        </Field>
        <Footer pending={pending} error={error} label={note ? 'Emitir nota de crédito' : 'Registrar abono'} onClose={onClose} />
      </form>
    </Shell>
  )
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Promesa de pago: pospone la suspensión automática hasta la fecha comprometida. */
export function PromiseDialog({ maxDays, overdue, openBalance, onClose, onSubmit }: {
  maxDays: number
  overdue: number
  openBalance: number
  onClose: () => void
  onSubmit: (body: { promised_date: string; amount: number | null; note: string | null }) => Promise<unknown>
}) {
  const today = new Date()
  const max = new Date(today.getFullYear(), today.getMonth(), today.getDate() + maxDays)
  const [day, setDay] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + Math.min(3, maxDays))))
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!day) return setError('Elija la fecha prometida.')
    setPending(true)
    setError(null)
    try {
      await onSubmit({ promised_date: day, amount: amount ? Number(amount) : null, note: note.trim() || null })
      onClose()
    } catch (err) {
      setError(errorText(err, 'No se pudo registrar la promesa.'))
    } finally {
      setPending(false)
    }
  }

  return (
    <Shell title="Promesa de pago" icon={<CalendarClock className="h-5 w-5 text-sky-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Hasta esa fecha la suspensión automática no suspende al cliente. Se da por cumplida al quedar sin deuda
          vencida (o al pagar el monto prometido); si llega la fecha sin eso, queda incumplida y la suspensión vuelve a aplicar.
        </p>
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 p-3 text-xs">
          <span className="text-muted-foreground">Vencido</span><span className="text-right font-mono text-foreground">{money(overdue)}</span>
          <span className="text-muted-foreground">Total por cobrar</span><span className="text-right font-mono text-foreground">{money(openBalance)}</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fecha prometida" hint={`Hasta ${maxDays} días`}>
            <input type="date" value={day} min={isoDay(today)} max={isoDay(max)} onChange={(e) => setDay(e.target.value)} className="input-field font-mono" />
          </Field>
          <Field label="Monto (opcional)" hint="Vacío: toda la deuda vencida">
            <input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="input-field font-mono" placeholder={overdue ? overdue.toFixed(2) : '0.00'} />
          </Field>
        </div>
        <Field label="Nota">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className="input-field" placeholder="Paga el viernes por transferencia" />
        </Field>
        <Footer pending={pending} error={error} label="Registrar promesa" onClose={onClose} />
      </form>
    </Shell>
  )
}
