import { FileText, FolderInput, RefreshCw } from 'lucide-react'
import { ACTION_LABELS } from '@/components/auditLogMeta'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { useBillingAudit } from './useClientBilling'
import { METHOD_LABELS, money } from './types'
import type { LedgerEntry } from './types'
import type { LedgerActions } from './LedgerTable'

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h5 className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{title}</h5>
      {children}
    </div>
  )
}

function Rows({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="space-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-mono text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Detalle expandido de una fila del libro: líneas, pagos aplicados, fechas e historial de auditoría. */
export function LedgerRowDetail({ clientId, entry, actions }: { clientId: string | undefined; entry: LedgerEntry; actions: LedgerActions }) {
  const dateFormat = useDateFormat()
  const d = entry.detail
  const audit = useBillingAudit(clientId, entry.type === 'invoice'
    ? { invoiceId: entry.invoice_id }
    : entry.type === 'payment' ? { paymentId: entry.payment_id } : {})

  return (
    <div className="grid gap-5 bg-secondary/10 p-4 text-xs md:grid-cols-3">
      {entry.type === 'invoice' && (
        <>
          <Block title="Líneas">
            {d.items?.length ? (
              <Rows rows={d.items.map((i: any) => [i.description, money(i.amount)] as [string, string])} />
            ) : <p className="text-muted-foreground">Sin desglose guardado.</p>}
          </Block>
          <Block title="Cobro">
            <Rows rows={[
              ['Vence', formatDate(d.due_date, dateFormat)],
              ['Pagado', money(d.amount_paid)],
              ['Saldo', money(d.balance_due)],
              ...(d.credit_applied ? [['Saldo a favor y notas aplicados', money(d.credit_applied)] as [string, string]] : []),
              ...(d.late_fee ? [['Recargo por mora', money(d.late_fee)] as [string, string]] : []),
              ...(d.paid_at ? [['Saldada el', formatDate(d.paid_at, dateFormat)] as [string, string]] : []),
              ...(d.cancel_reason ? [['Motivo de anulación', d.cancel_reason] as [string, string]] : []),
            ]} />
            {d.payments?.length > 0 && (
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {d.payments.map((p: any) => (
                  <li key={p.payment_id}>
                    {formatDate(p.payment_date, dateFormat)} · {METHOD_LABELS[p.method] ?? p.method} ·{' '}
                    <span className="font-mono text-foreground">{money(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {d.credit_notes?.length > 0 && (
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {d.credit_notes.map((n: any) => (
                  <li key={n.movement_id} className={n.voided ? 'line-through opacity-60' : ''}>
                    Nota de crédito {formatDate(n.created_at, dateFormat)} · <span className="font-mono text-foreground">{money(n.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Block>
        </>
      )}
      {entry.type === 'payment' && (
        <>
          <Block title="Aplicado a">
            {d.allocations?.length ? (
              <Rows rows={d.allocations.map((a: any) => [`Factura ${a.period ?? ''}`, money(a.amount)] as [string, string])} />
            ) : <p className="text-muted-foreground">No se aplicó a ninguna factura.</p>}
            {d.credit_generated > 0 && (
              <p className="text-muted-foreground">Saldo a favor generado: <span className="font-mono text-foreground">{money(d.credit_generated)}</span></p>
            )}
          </Block>
          <Block title="Pago">
            <Rows rows={[
              ['Medio', METHOD_LABELS[d.method] ?? d.method],
              ['Registró', d.user_name ?? '—'],
              ...(d.notes ? [['Notas', d.notes] as [string, string]] : []),
            ]} />
          </Block>
        </>
      )}
      {entry.type === 'credit' && (
        <Block title={entry.document}>
          <p className="text-muted-foreground">{entry.description}</p>
          <Rows rows={[
            ...(d.period ? [['Factura', d.period] as [string, string]] : []),
            ['Registró', d.user_name ?? 'Sistema'],
            ...(d.voided_at ? [['Anulado el', formatDate(d.voided_at, dateFormat)] as [string, string]] : []),
          ]} />
        </Block>
      )}
      {entry.type === 'event' && (
        <Block title={entry.document}>
          <p className="text-muted-foreground">{entry.description}</p>
          <Rows rows={[
            ...(d.period ? [['Por la factura', d.period] as [string, string]] : []),
            ...(d.user_name ? [['Responsable', d.user_name] as [string, string]] : []),
            ...(d.reactivated_at ? [['Reactivado el', formatDate(d.reactivated_at, dateFormat)] as [string, string]] : []),
            ...(d.suspended_at ? [['Suspendido el', formatDate(d.suspended_at, dateFormat)] as [string, string]] : []),
          ]} />
        </Block>
      )}
      {(entry.type === 'invoice' || entry.type === 'payment') && (
        <Block title="Historial">
          {audit.isLoading ? (
            <p className="flex items-center gap-1.5 text-muted-foreground"><RefreshCw className="h-3 w-3 animate-spin" /> Cargando…</p>
          ) : audit.data?.length ? (
            <ol className="space-y-1.5">
              {audit.data.map((e, i) => (
                <li key={i} className="text-muted-foreground">
                  <span className="text-foreground">{ACTION_LABELS[e.action] ?? e.summary ?? e.action}</span>
                  {' · '}{formatDate(e.created_at, dateFormat)}{e.user_name ? ` · ${e.user_name}` : ''}
                </li>
              ))}
            </ol>
          ) : <p className="text-muted-foreground">Sin eventos registrados.</p>}
        </Block>
      )}
      {entry.type === 'invoice' && entry.invoice_id && (
        <div className="flex flex-wrap gap-2 border-t border-border/40 pt-3 md:col-span-3">
          <button onClick={() => actions.onInvoicePdf(entry)} disabled={actions.busy[`invoice:${entry.invoice_id}`]} className="btn-secondary h-auto gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50">
            <FileText className="h-3.5 w-3.5" /> Descargar factura PDF
          </button>
          <button onClick={() => actions.onSaveInvoice(entry)} disabled={actions.busy[`save:${entry.invoice_id}`]} className="btn-secondary h-auto gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50">
            {actions.busy[`save:${entry.invoice_id}`] ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <FolderInput className="h-3.5 w-3.5" />} Guardar en Documentos
          </button>
        </div>
      )}
    </div>
  )
}
