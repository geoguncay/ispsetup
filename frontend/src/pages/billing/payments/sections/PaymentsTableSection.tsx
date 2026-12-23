/**
 * Tabla de pagos con paginación y acciones.
 */
import { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Ban, ChevronLeft, ChevronRight, DollarSign, Download, FileText, Loader2, RefreshCw, User } from 'lucide-react'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { usePaymentMethods } from '@/hooks/usePaymentMethods'
import { formatDate, formatTime } from '@/lib/utils'
import type { PaymentTransaction } from '../paymentsTypes'
interface PaymentsTableSectionProps {
  dateFormat: ReturnType<typeof useDateFormat>
  endRow: number
  handleDownloadReceipt: (paymentId: string) => Promise<void>
  hasExtraFilters: boolean
  isAdmin: boolean
  isLoading: boolean
  labelFor: ReturnType<typeof usePaymentMethods>['labelFor']
  listTotal: number
  money: (value: number) => string
  page: number
  pageSize: number
  receiptLoadingMap: Record<string, boolean>
  requestVoidPayment: (tx: PaymentTransaction) => void
  resetExtraFilters: () => void
  setPage: Dispatch<SetStateAction<number>>
  setPageSize: Dispatch<SetStateAction<number>>
  startRow: number
  timeFormat: ReturnType<typeof useTimeFormat>
  totalPages: number
  transactions: PaymentTransaction[]
}

export function PaymentsTableSection({ dateFormat, endRow, handleDownloadReceipt, hasExtraFilters, isAdmin, isLoading, labelFor, listTotal, money, page, pageSize, receiptLoadingMap, requestVoidPayment, resetExtraFilters, setPage, setPageSize, startRow, timeFormat, totalPages, transactions }: PaymentsTableSectionProps) {
  return (
    <>
      {/* ── Tabla de pagos ── */}
      {isLoading ? (
        <div className="glass-card p-12 flex items-center justify-center gap-2 text-muted-foreground text-sm">
          <Loader2 className="w-5 h-5 animate-spin text-brand-400" />
          <span>Consultando pagos...</span>
        </div>
      ) : transactions.length === 0 ? (
        <div className="glass-card p-12 text-center text-muted-foreground text-sm flex flex-col items-center gap-2">
          <DollarSign className="w-10 h-10 text-muted-foreground/30" />
          <p>No hay pagos registrados con los filtros seleccionados.</p>
          {hasExtraFilters && (
            <button type="button" onClick={resetExtraFilters} className="mt-1 btn-secondary !py-1.5 text-xs">
              Limpiar filtros
            </button>
          )}
        </div>
      ) : (
        <div className="glass-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Cliente</th>
                  <th>Aplicación</th>
                  <th>Método</th>
                  <th className="hidden lg:table-cell">Cobrado por</th>
                  <th className="hidden xl:table-cell">Referencia / Notas</th>
                  <th className="text-right">Monto</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => {
                  const isVoided = tx.status === 'cancelled'
                  return (
                    <tr
                      key={tx.id}
                      className={`hover:bg-secondary/20 transition-colors text-sm ${
                        isVoided ? 'opacity-60' : ''
                      }`}
                    >
                      <td className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                        {formatDate(tx.payment_date, dateFormat)}{' '}
                        {formatTime(tx.payment_date, timeFormat)}
                      </td>

                      <td>
                        <Link
                          to={`/clients/${tx.client_id}?tab=billing`}
                          className="font-semibold text-foreground hover:text-primary transition-colors flex items-center gap-1.5"
                        >
                          <User className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                          <span className="truncate max-w-[180px]">{tx.client_name ?? 'Cliente N/A'}</span>
                        </Link>
                        {tx.client_cedula && (
                          <span className="text-[11px] font-mono text-muted-foreground block mt-0.5">
                            {tx.client_cedula}
                          </span>
                        )}
                      </td>

                      <td>
                        <div className="flex flex-wrap items-center gap-1">
                          {tx.allocations && tx.allocations.length > 0 ? (
                            tx.allocations.map((alloc) => (
                              <span
                                key={`${alloc.invoice_id}-${alloc.amount}`}
                                className="text-[11px] bg-secondary/60 px-2 py-0.5 rounded border border-border text-foreground font-mono inline-flex items-center gap-1"
                                title={`Aplicado ${money(alloc.amount)}`}
                              >
                                <FileText className="w-3 h-3 text-muted-foreground" />
                                {alloc.period ?? 'Factura'}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] bg-secondary/50 px-2 py-0.5 rounded border border-border text-muted-foreground">
                              {tx.invoice_id ? 'Factura' : 'Abono a cuenta'}
                            </span>
                          )}
                          {tx.credit_amount > 0 && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 font-mono font-semibold">
                              +{money(tx.credit_amount)} a favor
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="font-medium text-foreground text-xs whitespace-nowrap">
                        {labelFor(tx.method)}
                      </td>

                      <td className="hidden lg:table-cell text-xs text-muted-foreground whitespace-nowrap">
                        {tx.user_name ?? 'Sistema'}
                      </td>

                      <td className="hidden xl:table-cell text-xs text-muted-foreground truncate max-w-[220px]">
                        {tx.notes || '—'}
                      </td>

                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-end">
                          <span
                            className={`font-bold font-mono text-sm ${
                              isVoided ? 'line-through text-muted-foreground' : 'text-emerald-400'
                            }`}
                          >
                            {money(Number(tx.amount))}
                          </span>
                          {isVoided && (
                            <span className="text-[9px] px-1.5 py-0 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 font-bold uppercase">
                              Anulado
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={receiptLoadingMap[tx.id]}
                            onClick={() => handleDownloadReceipt(tx.id)}
                            title="Descargar recibo PDF"
                            className="bg-primary/15 hover:bg-primary/25 text-primary border border-primary/30 font-semibold text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50"
                          >
                            {receiptLoadingMap[tx.id] ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span className="hidden sm:inline">Recibo</span>
                          </button>

                          {isAdmin && !isVoided && (
                            <button
                              type="button"
                              onClick={() => requestVoidPayment(tx)}
                              title="Anular pago"
                              className="p-1.5 rounded-md bg-secondary/60 hover:bg-rose-500/15 text-muted-foreground hover:text-rose-400 border border-border hover:border-rose-500/30 transition-colors cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Paginación */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-border text-xs text-muted-foreground">
            <div className="flex items-center gap-3">
              <span>
                Mostrando <strong className="text-foreground">{startRow}–{endRow}</strong> de{' '}
                <strong className="text-foreground">{listTotal}</strong> registro{listTotal === 1 ? '' : 's'}
              </span>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1) }}
                aria-label="Filas por página"
                className="bg-secondary/40 border border-border rounded-md px-2 py-1 text-xs text-foreground"
              >
                <option value={25}>25 / pág.</option>
                <option value={50}>50 / pág.</option>
                <option value={100}>100 / pág.</option>
              </select>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Anterior
                </button>
                <span className="font-mono text-foreground">{page} / {totalPages}</span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Siguiente
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
