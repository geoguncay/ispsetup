/**
 * Tabla de facturas con orden, paginación y acciones por fila.
 */
import { Fragment, Dispatch, SetStateAction, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, Ban, ChevronDown, ChevronLeft, ChevronRight, CreditCard, Download, ExternalLink, FileText, Loader2, MoreHorizontal, Pencil, Receipt, ReceiptText, RefreshCw, Trash2, User } from 'lucide-react'
import { useCurrencySymbol, useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { InvoiceRowDetail } from '../InvoiceRowDetail'
import { INVOICE_STATUS_META, type InvoiceRow, type InvoiceSortField } from '../types'
interface InvoicesTableSectionProps {
  hasActiveFilters: boolean
  resetFilters: () => void
  setPage: Dispatch<SetStateAction<number>>
  page: number
  pageSize: number
  setPageSize: Dispatch<SetStateAction<number>>
  money: (value: number) => string
  invoices: InvoiceRow[]
  total: number
  startRow: number
  endRow: number
  totalPages: number
  isLoading: boolean
  error: unknown
  isAdmin: boolean
  currencySymbol: ReturnType<typeof useCurrencySymbol>
  dateFormat: ReturnType<typeof useDateFormat>
  expandedId: string | null
  setExpandedId: Dispatch<SetStateAction<string | null>>
  openMenuId: string | null
  setOpenMenuId: Dispatch<SetStateAction<string | null>>
  pdfLoadingMap: Record<string, boolean>
  receiptLoadingMap: Record<string, boolean>
  handleDownloadInvoicePdf: (invoice: InvoiceRow) => void
  handleDownloadReceipt: (paymentId: string) => void
  renderSortIcon: (field: InvoiceSortField) => ReactNode
  toggleSort: (field: InvoiceSortField) => void
  requestDeleteInvoice: (invoice: InvoiceRow) => void
  requestVoidInvoice: (invoice: InvoiceRow) => void
  setSelectedInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
  setEditingInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
  setCreditNoteInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
}

export function InvoicesTableSection({ hasActiveFilters, resetFilters, setPage, page, pageSize, setPageSize, money, invoices, total, startRow, endRow, totalPages, isLoading, error, isAdmin, currencySymbol, dateFormat, expandedId, setExpandedId, openMenuId, setOpenMenuId, pdfLoadingMap, receiptLoadingMap, handleDownloadInvoicePdf, handleDownloadReceipt, renderSortIcon, toggleSort, requestDeleteInvoice, requestVoidInvoice, setSelectedInvoice, setEditingInvoice, setCreditNoteInvoice }: InvoicesTableSectionProps) {
  return (
    <>
    {/* ── Tabla de facturas ── */}
    {isLoading ? (
      <div className="glass-card p-12 flex items-center justify-center gap-2 text-muted-foreground text-sm">
        <Loader2 className="w-5 h-5 animate-spin text-brand-400" />
        <span>Cargando facturas...</span>
      </div>
    ) : error ? (
      <div className="glass-card p-10 text-center text-rose-400 text-sm font-medium flex items-center justify-center gap-2">
        <AlertCircle className="w-5 h-5" /> Error al consultar las facturas
      </div>
    ) : invoices.length === 0 ? (
      <div className="glass-card p-12 text-center text-muted-foreground text-sm flex flex-col items-center gap-2">
        <Receipt className="w-10 h-10 text-muted-foreground/30" />
        <p>No se encontraron facturas con los filtros seleccionados.</p>
        {hasActiveFilters && (
          <button type="button" onClick={resetFilters} className="mt-1 btn-secondary !py-1.5 text-xs">
            Limpiar filtros
          </button>
        )}
      </div>
    ) : (
      <div className="glass-card overflow-visible">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8" />
                <th>
                  <button
                    type="button"
                    onClick={() => toggleSort('client')}
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    <span>Cliente</span>
                    {renderSortIcon('client')}
                  </button>
                </th>
                <th className="hidden md:table-cell">Periodo / Concepto</th>
                <th className="text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('amount')}
                    className="inline-flex items-center gap-1 hover:text-foreground ml-auto"
                  >
                    <span>Monto</span>
                    {renderSortIcon('amount')}
                  </button>
                </th>
                <th className="hidden sm:table-cell text-right">Pagado</th>
                <th className="text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('balance_due')}
                    className="inline-flex items-center gap-1 hover:text-foreground ml-auto"
                  >
                    <span>Saldo</span>
                    {renderSortIcon('balance_due')}
                  </button>
                </th>
                <th className="hidden lg:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('issue_date')}
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    <span>Emisión</span>
                    {renderSortIcon('issue_date')}
                  </button>
                </th>
                <th className="hidden sm:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('due_date')}
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    <span>Vencimiento</span>
                    {renderSortIcon('due_date')}
                  </button>
                </th>
                <th>Estado</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => {
                const isExpanded = expandedId === inv.id
                const isUnpaid = inv.status === 'pending' || inv.status === 'partial' || inv.status === 'overdue'
                const hasPayments = inv.allocations.length > 0 || Boolean(inv.payment_id)
                const canVoid = isAdmin && inv.status !== 'cancelled' && inv.amount_paid > 0
                const canDelete = isAdmin && isUnpaid && !hasPayments
                const canCreditNote = isAdmin && isUnpaid && inv.balance_due > 0
                const meta = INVOICE_STATUS_META[inv.status] ?? {
                  label: inv.status,
                  badgeClass: 'bg-secondary text-foreground border-border',
                }
                const hasMenuItems = isUnpaid || canVoid

                return (
                  <Fragment key={inv.id}>
                    <tr className={`hover:bg-secondary/20 transition-colors ${isExpanded ? 'bg-secondary/15' : ''}`}>
                      <td className="pr-0">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : inv.id)}
                          aria-label={isExpanded ? 'Ocultar detalle' : 'Ver detalle'}
                          className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-primary" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </td>

                      <td>
                        <div className="min-w-0">
                          <Link
                            to={`/clients/${inv.client_id}?tab=billing`}
                            className="font-semibold text-foreground hover:text-primary transition-colors flex items-center gap-1.5"
                          >
                            <User className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                            <span className="truncate max-w-[200px]">{inv.client_name ?? 'Cliente N/A'}</span>
                          </Link>
                          <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                            {inv.client_cedula && <span className="font-mono">{inv.client_cedula}</span>}
                            {inv.router_name && (
                              <span className="hidden xl:inline-block px-1.5 py-0 rounded bg-secondary/70 border border-border/60 text-[10px]">
                                {inv.router_name}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="hidden md:table-cell">
                        <div className="space-y-0.5">
                          <span className="font-mono font-semibold text-foreground text-xs block">
                            {inv.period}
                          </span>
                          <span className="text-[11px] text-muted-foreground block truncate max-w-[220px]">
                            {inv.concept || inv.plan_name || 'Sin plan'}
                          </span>
                        </div>
                      </td>

                      <td className="text-right font-mono font-semibold text-foreground text-xs">
                        <span className={inv.status === 'cancelled' ? 'line-through text-muted-foreground' : ''}>
                          {money(inv.amount)}
                        </span>
                      </td>

                      <td className="hidden sm:table-cell text-right font-mono text-xs">
                        <span className={inv.amount_paid > 0 ? 'text-emerald-400 font-semibold' : 'text-muted-foreground'}>
                          {money(inv.amount_paid)}
                        </span>
                      </td>

                      <td className="text-right font-mono text-xs font-bold">
                        <span
                          className={
                            inv.status === 'cancelled'
                              ? 'text-muted-foreground'
                              : inv.status === 'overdue'
                                ? 'text-rose-400'
                                : inv.balance_due > 0
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                          }
                        >
                          {money(inv.balance_due)}
                        </span>
                      </td>

                      <td className="hidden lg:table-cell text-xs text-muted-foreground font-mono">
                        {formatDate(inv.issue_date, dateFormat)}
                      </td>

                      <td className="hidden sm:table-cell text-xs font-mono">
                        <span className={inv.status === 'overdue' ? 'text-rose-400 font-semibold' : 'text-muted-foreground'}>
                          {formatDate(inv.due_date, dateFormat)}
                        </span>
                      </td>

                      <td>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-bold border uppercase tracking-wide ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      </td>

                      <td className="text-right">
                        <div className="inline-flex items-center justify-end gap-1.5" data-invoice-menu>
                          {isUnpaid && (
                            <button
                              type="button"
                              onClick={() => setSelectedInvoice(inv)}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1 cursor-pointer transition-colors"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              <span>Cobrar</span>
                            </button>
                          )}

                          {inv.status === 'paid' && inv.payment_id && (
                            <button
                              type="button"
                              disabled={receiptLoadingMap[inv.payment_id]}
                              onClick={() => handleDownloadReceipt(inv.payment_id!)}
                              title="Descargar recibo de pago PDF"
                              className="bg-primary/15 hover:bg-primary/25 text-primary border border-primary/30 font-semibold text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50"
                            >
                              {receiptLoadingMap[inv.payment_id] ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              <span className="hidden xl:inline">Recibo</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={pdfLoadingMap[inv.id]}
                            onClick={() => handleDownloadInvoicePdf(inv)}
                            title="Descargar factura PDF"
                            className="p-1.5 rounded-md bg-secondary/60 hover:bg-secondary text-muted-foreground hover:text-foreground border border-border transition-colors disabled:opacity-50"
                          >
                            {pdfLoadingMap[inv.id] ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <FileText className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {hasMenuItems && (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => setOpenMenuId(openMenuId === inv.id ? null : inv.id)}
                                aria-label="Más acciones"
                                className="p-1.5 rounded-md bg-secondary/60 hover:bg-secondary text-muted-foreground hover:text-foreground border border-border transition-colors"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>

                              {openMenuId === inv.id && (
                                <div className="absolute right-0 mt-1.5 w-48 rounded-lg border border-border bg-surface-50 shadow-xl py-1 z-30 text-left animate-fade-in">
                                  {isUnpaid && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); setEditingInvoice(inv) }}
                                      className="w-full px-3 py-2 text-xs text-foreground hover:bg-secondary/70 flex items-center gap-2"
                                    >
                                      <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                                      Editar factura
                                    </button>
                                  )}

                                  {canCreditNote && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); setCreditNoteInvoice(inv) }}
                                      className="w-full px-3 py-2 text-xs text-violet-300 hover:bg-secondary/70 flex items-center gap-2"
                                    >
                                      <ReceiptText className="w-3.5 h-3.5" />
                                      Nota de crédito
                                    </button>
                                  )}

                                  <Link
                                    to={`/clients/${inv.client_id}?tab=billing`}
                                    onClick={() => setOpenMenuId(null)}
                                    className="w-full px-3 py-2 text-xs text-foreground hover:bg-secondary/70 flex items-center gap-2"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5 text-muted-foreground" />
                                    Ir al cliente
                                  </Link>

                                  {(canVoid || canDelete) && <hr className="my-1 border-border/60" />}

                                  {canVoid && (
                                    <button
                                      type="button"
                                      onClick={() => requestVoidInvoice(inv)}
                                      className="w-full px-3 py-2 text-xs text-amber-400 hover:bg-secondary/70 flex items-center gap-2"
                                    >
                                      <Ban className="w-3.5 h-3.5" />
                                      Anular factura
                                    </button>
                                  )}

                                  {canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => requestDeleteInvoice(inv)}
                                      className="w-full px-3 py-2 text-xs text-rose-400 hover:bg-secondary/70 flex items-center gap-2"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      Eliminar factura
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr>
                        <td colSpan={10} className="p-0">
                          <InvoiceRowDetail
                            invoice={inv}
                            currencySymbol={currencySymbol}
                            dateFormat={dateFormat}
                            receiptLoadingMap={receiptLoadingMap}
                            onDownloadReceipt={handleDownloadReceipt}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
              <strong className="text-foreground">{total}</strong> factura{total === 1 ? '' : 's'}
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
