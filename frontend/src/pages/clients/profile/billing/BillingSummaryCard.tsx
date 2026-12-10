import { AlertTriangle, HandCoins, Plus, Wallet } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { Section, StatTile } from '../stats/chartKit'
import { METHOD_LABELS, money } from './types'
import type { BillingSummary } from './types'

interface Props {
  summary: BillingSummary
  applyingCredit: boolean
  onRegisterPayment: () => void
  onNewInvoice: () => void
  onApplyCredit: () => void
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Resumen de cuenta: saldo, vencido, saldo a favor, próxima factura y puntualidad, con las acciones. */
export function BillingSummaryCard({ summary: s, applyingCredit, onRegisterPayment, onNewInvoice, onApplyCredit }: Props) {
  const dateFormat = useDateFormat()
  const canApplyCredit = s.credit_balance > 0 && s.open_balance > 0
  const suspension = s.estimated_suspension
  const suspensionDue = suspension && new Date(suspension.date) <= new Date()

  return (
    <Section
      title="Resumen de cuenta"
      subtitle={`Puntualidad y totales de los últimos ${s.window_months} meses.`}
      actions={
        <div className="flex flex-wrap gap-2">
          <button onClick={onRegisterPayment} className="btn-primary text-xs py-1.5 px-3 h-auto flex items-center gap-1.5">
            <Wallet className="w-3.5 h-3.5" /> Registrar pago
          </button>
          <button onClick={onNewInvoice} className="btn-secondary text-xs py-1.5 px-3 h-auto flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Nueva factura
          </button>
          {canApplyCredit && (
            <button
              onClick={onApplyCredit}
              disabled={applyingCredit}
              className="btn-secondary text-xs py-1.5 px-3 h-auto flex items-center gap-1.5 disabled:opacity-50"
            >
              <HandCoins className="w-3.5 h-3.5" /> Aplicar saldo a favor
            </button>
          )}
        </div>
      }
    >
      {suspension && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {suspensionDue ? 'Califica para suspensión automática' : `Suspensión automática estimada el ${formatDate(suspension.date, dateFormat)}`}
            {' '}por la factura {suspension.period} si no se paga.
          </span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatTile
          label="Saldo de la cuenta"
          value={s.account_balance < 0 ? `${money(-s.account_balance)} a favor` : money(s.account_balance)}
          tone={s.account_balance <= 0 ? 'good' : s.overdue_balance > 0 ? 'bad' : 'warn'}
          hint={s.open_invoices ? `${plural(s.open_invoices, 'factura', 'facturas')} con saldo` : 'Al día'}
        />
        <StatTile
          label="Vencido"
          value={money(s.overdue_balance)}
          tone={s.overdue_balance > 0 ? 'bad' : 'good'}
          hint={s.overdue_invoices ? `${plural(s.overdue_invoices, 'factura', 'facturas')} · ${s.oldest_overdue_days} d de mora` : 'Nada vencido'}
        />
        <StatTile
          label="Saldo a favor"
          value={money(s.credit_balance)}
          tone={s.credit_balance > 0 ? 'good' : 'default'}
          hint={canApplyCredit ? 'Se puede aplicar a facturas abiertas' : undefined}
        />
        <StatTile
          label="Próxima factura"
          value={s.next_invoice ? money(s.next_invoice.amount) : '—'}
          hint={s.next_invoice
            ? `${s.next_invoice.period} · emisión ${formatDate(s.next_invoice.issue_date, dateFormat)}`
            : s.billing_stopped ? 'Detenida por suspensión' : 'Sin plan activo'}
        />
        <StatTile
          label="Pagos a tiempo"
          value={s.on_time_pct == null ? '—' : `${Math.round(s.on_time_pct)} %`}
          tone={s.on_time_pct == null ? 'default' : s.on_time_pct >= 90 ? 'good' : s.on_time_pct >= 60 ? 'warn' : 'bad'}
          hint={s.avg_days_late != null
            ? `Retraso medio ${String(s.avg_days_late).replace('.', ',')} d · ${plural(s.invoices_measured, 'factura', 'facturas')}`
            : `${plural(s.invoices_measured, 'factura medida', 'facturas medidas')}`}
        />
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs md:grid-cols-4">
        {[
          ['Facturado en el periodo', money(s.invoiced_in_window)],
          ['Cobrado en el periodo', `${money(s.paid_in_window)} · ${plural(s.payments_in_window, 'pago', 'pagos')}`],
          ['Último pago', s.last_payment
            ? `${money(s.last_payment.amount)} · ${formatDate(s.last_payment.date, dateFormat)}`
            : '—'],
          ['Medio habitual', s.preferred_method ? METHOD_LABELS[s.preferred_method] ?? s.preferred_method : '—'],
          ['Facturado histórico', money(s.lifetime_invoiced)],
          ['Cobrado histórico', money(s.lifetime_paid)],
          ['Factura promedio', money(s.average_invoice)],
          ['Antigüedad', s.months_as_client == null ? '—'
            : s.months_as_client < 12 ? plural(s.months_as_client, 'mes', 'meses')
              : `${plural(Math.floor(s.months_as_client / 12), 'año', 'años')}${s.months_as_client % 12 ? ` ${s.months_as_client % 12} m` : ''}`],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2 border-b border-border/20 py-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono font-semibold text-foreground text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}
