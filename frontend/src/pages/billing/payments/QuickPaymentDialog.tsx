/**
 * QuickPaymentDialog — Cobro rápido de ventanilla directamente desde Pagos:
 * busca al cliente, muestra su saldo y facturas abiertas, y permite cobrar
 * una factura concreta (total o parcial) o registrar un abono a cuenta.
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  CheckCircle,
  DollarSign,
  Loader2,
  Receipt,
  Search,
  User,
  X,
} from 'lucide-react'
import api from '@/services/api'
import { useCurrencySymbol, useDateFormat } from '@/hooks/useDateFormat'
import { usePaymentMethods } from '@/hooks/usePaymentMethods'
import { formatDate } from '@/lib/utils'
import {
  formatCurrency,
  INVOICE_STATUS_META,
  type InvoiceListResponse,
  type InvoiceRow,
} from '@/pages/billing/invoices/types'

interface ClientSearchItem {
  id: string
  full_name: string
  cedula: string
  active: boolean
}

export interface QuickPaymentResult {
  id: string
  amount: number
  credit_amount?: number
  allocations?: { invoice_id: string; period?: string | null; amount: number }[]
  client_name?: string | null
}

interface Props {
  isOpen: boolean
  onClose: () => void
  onSuccess?: (payment: QuickPaymentResult) => void
}

function todayLocalISO(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export function QuickPaymentDialog({ isOpen, onClose, onSuccess }: Props) {
  if (!isOpen) return null
  return <QuickPaymentBody onClose={onClose} onSuccess={onSuccess} />
}

function QuickPaymentBody({ onClose, onSuccess }: Omit<Props, 'isOpen'>) {
  const queryClient = useQueryClient()
  const currencySymbol = useCurrencySymbol()
  const dateFormat = useDateFormat()
  const { methods } = usePaymentMethods()
  const money = (v: number) => formatCurrency(v, currencySymbol)

  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [selectedClient, setSelectedClient] = useState<ClientSearchItem | null>(null)
  const [targetInvoiceId, setTargetInvoiceId] = useState<string | null>(null) // null = abono a cuenta
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<string>(() => methods[0]?.value ?? 'cash')
  const [paymentDate, setPaymentDate] = useState<string>(() => todayLocalISO())
  const [notes, setNotes] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 250)
    return () => window.clearTimeout(t)
  }, [searchInput])

  // Buscar clientes por nombre o cédula
  const { data: clients = [], isLoading: searchingClients } = useQuery({
    queryKey: ['quick-payment-client-search', debouncedSearch],
    enabled: !selectedClient && debouncedSearch.length >= 2,
    queryFn: async (): Promise<ClientSearchItem[]> => {
      const { data } = await api.get('/clients', {
        params: { search: debouncedSearch, limit: 10 },
      })
      return data.items ?? []
    },
  })

  // Cargar facturas del cliente seleccionado para mostrar abiertas (pendientes/parciales/vencidas)
  const { data: clientInvoicesData, isLoading: loadingInvoices } = useQuery({
    queryKey: ['quick-payment-client-invoices', selectedClient?.id],
    enabled: Boolean(selectedClient?.id),
    queryFn: async (): Promise<InvoiceListResponse> => {
      const { data } = await api.get('/invoices/list', {
        params: {
          client_id: selectedClient!.id,
          sort_by: 'due_date',
          sort_dir: 'asc',
          page: 1,
          page_size: 50,
        },
      })
      return data
    },
  })

  const openInvoices: InvoiceRow[] = (clientInvoicesData?.items ?? []).filter(
    (inv) => inv.status === 'pending' || inv.status === 'partial' || inv.status === 'overdue',
  )
  const totalOpenBalance = openInvoices.reduce((sum, inv) => sum + inv.balance_due, 0)
  const totalOverdueBalance = openInvoices
    .filter((inv) => inv.status === 'overdue')
    .reduce((sum, inv) => sum + inv.balance_due, 0)

  const handleSelectClient = (client: ClientSearchItem) => {
    setSelectedClient(client)
    setTargetInvoiceId(null)
    setAmount('')
    setErrorMsg(null)
  }

  const handleClearClient = () => {
    setSelectedClient(null)
    setTargetInvoiceId(null)
    setAmount('')
    setErrorMsg(null)
  }

  const handlePickTarget = (invoice: InvoiceRow | null) => {
    if (!invoice) {
      setTargetInvoiceId(null)
      setAmount(totalOpenBalance > 0 ? totalOpenBalance.toFixed(2) : '')
    } else {
      setTargetInvoiceId(invoice.id)
      setAmount(invoice.balance_due.toFixed(2))
    }
    setErrorMsg(null)
  }

  const registerMutation = useMutation({
    mutationFn: async (): Promise<QuickPaymentResult> => {
      if (!selectedClient) throw new Error('Selecciona un cliente')
      const payload = {
        ...(targetInvoiceId
          ? { invoice_id: targetInvoiceId }
          : { client_id: selectedClient.id }),
        amount: parseFloat(amount),
        method,
        notes: notes.trim() || null,
        payment_date: paymentDate ? `${paymentDate}T12:00:00` : null,
      }
      const { data } = await api.post('/payments', payload)
      return data
    },
    onSuccess: (payment) => {
      queryClient.invalidateQueries({ queryKey: ['payments'] })
      queryClient.invalidateQueries({ queryKey: ['invoices'] })
      queryClient.invalidateQueries({ queryKey: ['invoices-list'] })
      queryClient.invalidateQueries({ queryKey: ['client-invoices'] })
      queryClient.invalidateQueries({ queryKey: ['client-payments'] })
      queryClient.invalidateQueries({ queryKey: ['client'] })
      onSuccess?.(payment)
      onClose()
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setErrorMsg(typeof detail === 'string' ? detail : 'No se pudo registrar el pago.')
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMsg(null)
    if (!selectedClient) {
      setErrorMsg('Selecciona un cliente para registrar el cobro.')
      return
    }
    const parsed = parseFloat(amount)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setErrorMsg('Ingresa un monto mayor a 0.')
      return
    }
    if (paymentDate && paymentDate > todayLocalISO()) {
      setErrorMsg('La fecha de pago no puede ser futura.')
      return
    }
    registerMutation.mutate()
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="glass-card w-full max-w-lg shadow-2xl relative flex flex-col max-h-[90vh] animate-fade-in">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-emerald-400" />
            <span>Registrar cobro rápido</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
          {errorMsg && (
            <div className="p-3 bg-destructive/10 border border-destructive/25 rounded-lg text-destructive text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {/* Selector de cliente */}
          {!selectedClient ? (
            <div className="space-y-2">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                Buscar cliente
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Escribe nombre o cédula del cliente..."
                  className="input-field pl-10"
                />
              </div>
              {searchingClients && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Buscando clientes...</span>
                </div>
              )}
              {!searchingClients && debouncedSearch.length >= 2 && clients.length === 0 && (
                <p className="text-xs text-muted-foreground py-2">
                  No se encontraron clientes con «{debouncedSearch}».
                </p>
              )}
              {clients.length > 0 && (
                <ul className="rounded-lg border border-border bg-secondary/20 divide-y divide-border/50 max-h-52 overflow-y-auto">
                  {clients.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectClient(c)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-secondary/60 flex items-center justify-between gap-2 transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-foreground truncate">{c.full_name}</p>
                          <p className="text-[11px] font-mono text-muted-foreground">{c.cedula}</p>
                        </div>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            c.active
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-amber-500/15 text-amber-400'
                          }`}
                        >
                          {c.active ? 'Activo' : 'Suspendido'}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <>
              {/* Tarjeta del cliente seleccionado */}
              <div className="rounded-xl border border-border/70 bg-secondary/30 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-brand-500/15 text-brand-400 flex items-center justify-center flex-shrink-0">
                      <User className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-foreground text-sm truncate">{selectedClient.full_name}</p>
                      <p className="text-xs font-mono text-muted-foreground">{selectedClient.cedula}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearClient}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    Cambiar
                  </button>
                </div>

                {!selectedClient.active && (
                  <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-[11px] text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      Cliente suspendido: si el pago cubre la deuda vencida ({money(totalOverdueBalance)}), se reactivará automáticamente en el router.
                    </span>
                  </div>
                )}

                {loadingInvoices ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Consultando facturas abiertas...</span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">Aplicación del cobro</span>
                      <span className="font-mono text-muted-foreground">
                        Saldo abierto: <strong className="text-foreground">{money(totalOpenBalance)}</strong>
                      </span>
                    </div>

                    <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                      {/* Opción: abono a cuenta */}
                      <button
                        type="button"
                        onClick={() => handlePickTarget(null)}
                        className={`w-full px-3 py-2 rounded-lg border text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                          targetInvoiceId === null
                            ? 'bg-emerald-500/10 border-emerald-500/40 text-foreground'
                            : 'bg-card/50 border-border/60 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <div>
                          <p className="font-semibold text-foreground">Abono a cuenta (automático)</p>
                          <p className="text-[11px] text-muted-foreground">
                            {openInvoices.length > 0
                              ? 'Se aplica a las facturas abiertas desde la más antigua; excedente a favor.'
                              : 'Sin facturas abiertas: quedará como saldo a favor.'}
                          </p>
                        </div>
                        {totalOpenBalance > 0 && (
                          <span className="font-mono font-bold text-emerald-400 flex-shrink-0">
                            {money(totalOpenBalance)}
                          </span>
                        )}
                      </button>

                      {/* Facturas abiertas */}
                      {openInvoices.map((inv) => {
                        const selected = targetInvoiceId === inv.id
                        const meta = INVOICE_STATUS_META[inv.status]
                        return (
                          <button
                            key={inv.id}
                            type="button"
                            onClick={() => handlePickTarget(inv)}
                            className={`w-full px-3 py-2 rounded-lg border text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                              selected
                                ? 'bg-emerald-500/10 border-emerald-500/40 text-foreground'
                                : 'bg-card/50 border-border/60 text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Receipt className="w-3.5 h-3.5 text-brand-400 flex-shrink-0" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono font-semibold text-foreground">
                                    Factura {inv.period}
                                  </span>
                                  <span className={`text-[9px] px-1.5 py-0 rounded-full border font-bold uppercase ${meta.badgeClass}`}>
                                    {meta.label}
                                  </span>
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                  Vence {formatDate(inv.due_date, dateFormat)}
                                  {inv.amount_paid > 0 ? ` · Pagado ${money(inv.amount_paid)}` : ''}
                                </p>
                              </div>
                            </div>
                            <span className="font-mono font-bold text-foreground flex-shrink-0">
                              {money(inv.balance_due)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Monto y Fecha */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                    Monto ({currencySymbol})
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={totalOpenBalance > 0 ? totalOpenBalance.toFixed(2) : '0.00'}
                    className="input-field font-mono text-base font-bold text-brand-300"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                    Fecha del pago
                  </label>
                  <input
                    type="date"
                    required
                    max={todayLocalISO()}
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="input-field font-mono"
                  />
                </div>
              </div>

              {/* Métodos de pago dinámicos */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                  Método de pago
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {methods.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => setMethod(m.value)}
                      className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-all cursor-pointer text-center ${
                        method === m.value
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/35'
                          : 'bg-secondary/40 text-muted-foreground border-border hover:bg-secondary/60 hover:text-foreground'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Referencia / Notas */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                  Referencia / Notas <span className="normal-case font-normal">(opcional)</span>
                </label>
                <input
                  type="text"
                  maxLength={255}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ej: Transferencia #829302, pago en ventanilla..."
                  className="input-field"
                />
              </div>
            </>
          )}

          {/* Footer */}
          <div className="flex gap-3 pt-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary flex-1 justify-center"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!selectedClient || registerMutation.isPending}
              className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-lg text-sm font-semibold transition-all flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 disabled:opacity-50"
            >
              {registerMutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Registrando...
                </>
              ) : (
                <>
                  <CheckCircle className="w-4 h-4" />
                  Confirmar cobro
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
