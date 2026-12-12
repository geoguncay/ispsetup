/**
 * InvoiceRowDetail — Panel expandible con el desglose completo de una factura:
 * líneas con impuestos, pagos aplicados (con recibo PDF por pago), notas de crédito,
 * saldo a favor aplicado y metadatos de auditoría.
 */
import { Link } from 'react-router-dom'
import {
  Download,
  ExternalLink,
  FileText,
  HandCoins,
  ReceiptText,
  RefreshCw,
  Ban,
} from 'lucide-react'
import { formatDate, type DateFormat } from '@/lib/utils'
import {
  formatCurrency,
  formatPaymentMethod,
  ITEM_KIND_LABELS,
  type InvoiceRow,
} from './types'

interface Props {
  invoice: InvoiceRow
  currencySymbol: string
  dateFormat: DateFormat
  receiptLoadingMap: Record<string, boolean>
  onDownloadReceipt: (paymentId: string) => void
}

export function InvoiceRowDetail({
  invoice,
  currencySymbol,
  dateFormat,
  receiptLoadingMap,
  onDownloadReceipt,
}: Props) {
  const money = (v: number) => formatCurrency(v, currencySymbol)

  return (
    <div className="bg-secondary/20 border-t border-border/60 px-5 py-4 space-y-4 text-xs animate-fade-in">
      {/* Cabecera de contexto */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/40">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span>
            ID: <span className="font-mono text-foreground">{invoice.id.slice(0, 8).toUpperCase()}</span>
          </span>
          {invoice.concept && (
            <span>
              Concepto: <span className="text-foreground font-medium">{invoice.concept}</span>
            </span>
          )}
          {invoice.paid_at && (
            <span>
              Pagada el: <span className="font-mono text-emerald-400">{formatDate(invoice.paid_at, dateFormat)}</span>
            </span>
          )}
          {invoice.cancelled_at && (
            <span className="inline-flex items-center gap-1 text-rose-400">
              <Ban className="w-3.5 h-3.5" />
              Anulada el {formatDate(invoice.cancelled_at, dateFormat)}
              {invoice.cancel_reason ? ` · "${invoice.cancel_reason}"` : ''}
            </span>
          )}
        </div>

        <Link
          to={`/clients/${invoice.client_id}?tab=billing`}
          className="inline-flex items-center gap-1.5 text-brand-400 hover:text-brand-300 font-medium"
        >
          <span>Ver estado de cuenta del cliente</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Columna izquierda: Líneas de factura */}
        <div className="rounded-lg border border-border/60 bg-card/50 p-3.5 space-y-2.5">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-brand-400" />
            Detalle de líneas ({invoice.items.length})
          </h4>
          {invoice.items.length === 0 ? (
            <p className="text-muted-foreground">
              {invoice.concept || invoice.plan_name || 'Sin desglose de líneas'} —{' '}
              <span className="font-mono text-foreground">{money(invoice.amount)}</span>
            </p>
          ) : (
            <div className="divide-y divide-border/40">
              {invoice.items.map((item) => (
                <div key={item.id} className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-foreground">{item.description}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground border border-border/60">
                        {ITEM_KIND_LABELS[item.kind] ?? item.kind}
                      </span>
                    </div>
                    {item.tax_rate > 0 && (
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        Impuesto ({item.tax_rate}%): {money(item.tax_amount)}
                      </p>
                    )}
                  </div>
                  <span className="font-mono font-semibold text-foreground flex-shrink-0">
                    {money(item.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Columna derecha: Pagos aplicados, notas de crédito y saldo a favor */}
        <div className="rounded-lg border border-border/60 bg-card/50 p-3.5 space-y-3">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
            <HandCoins className="w-3.5 h-3.5 text-emerald-400" />
            Pagos y abonos aplicados
          </h4>

          {invoice.allocations.length === 0 && invoice.credit_applied <= 0 && invoice.credit_notes.length === 0 ? (
            <p className="text-muted-foreground">Sin pagos ni abonos registrados en esta factura.</p>
          ) : (
            <div className="space-y-2">
              {invoice.allocations.map((alloc) => (
                <div
                  key={`${alloc.payment_id}-${alloc.amount}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-secondary/30 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {formatPaymentMethod(alloc.method)}
                      {alloc.payment_date && (
                        <span className="text-muted-foreground font-mono font-normal ml-2">
                          {formatDate(alloc.payment_date, dateFormat)}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="font-mono font-semibold text-emerald-400">
                      {money(alloc.amount)}
                    </span>
                    <button
                      type="button"
                      disabled={receiptLoadingMap[alloc.payment_id]}
                      onClick={() => onDownloadReceipt(alloc.payment_id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-primary/15 hover:bg-primary/25 text-primary border border-primary/25 font-medium transition-colors disabled:opacity-50"
                      title="Descargar recibo PDF de este pago"
                    >
                      {receiptLoadingMap[alloc.payment_id] ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <Download className="w-3 h-3" />
                      )}
                      <span>Recibo</span>
                    </button>
                  </div>
                </div>
              ))}

              {invoice.credit_applied > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-sky-500/25 bg-sky-500/10 px-2.5 py-2 text-sky-300">
                  <span>Saldo a favor aplicado</span>
                  <span className="font-mono font-semibold">{money(invoice.credit_applied)}</span>
                </div>
              )}

              {invoice.credit_notes.map((cn) => (
                <div
                  key={cn.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-violet-500/25 bg-violet-500/10 px-2.5 py-2 text-violet-300"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ReceiptText className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="truncate">
                      Nota de crédito{cn.description ? `: ${cn.description}` : ''}
                    </span>
                  </div>
                  <span className="font-mono font-semibold flex-shrink-0">-{money(cn.amount)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Resumen de saldo */}
          <div className="pt-2 border-t border-border/40 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">
              Total: <strong className="font-mono text-foreground">{money(invoice.amount)}</strong>
            </span>
            <span className="text-muted-foreground">
              Pagado: <strong className="font-mono text-emerald-400">{money(invoice.amount_paid)}</strong>
            </span>
            <span className="text-muted-foreground">
              Saldo:{' '}
              <strong className={`font-mono ${invoice.balance_due > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                {money(invoice.balance_due)}
              </strong>
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
