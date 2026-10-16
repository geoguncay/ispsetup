/**
 * PaymentsPage — Pagos recibidos por periodo (día, semana, mes, trimestre,
 * semestre, año o rango personalizado) con totales por método de pago.
 */
import { useState } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  DollarSign, RefreshCw, Calendar, ArrowUpRight, CreditCard, Wallet, Download, Clock, Landmark, User, FileText,
  ChevronLeft, ChevronRight, Search
} from 'lucide-react'
import api from '@/services/api'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { formatDate, formatTime } from '@/lib/utils'

type Period = 'day' | 'week' | 'month' | 'quarter' | 'semester' | 'year' | 'custom'

const PERIODS: { id: Period; label: string; title: string }[] = [
  { id: 'day', label: 'Hoy', title: 'Pagos del día' },
  { id: 'week', label: 'Semana', title: 'Pagos de la semana' },
  { id: 'month', label: 'Mes', title: 'Pagos del mes' },
  { id: 'quarter', label: 'Trimestre', title: 'Pagos del trimestre' },
  { id: 'semester', label: 'Semestre', title: 'Pagos del semestre' },
  { id: 'year', label: 'Año', title: 'Pagos del año' },
  { id: 'custom', label: 'Personalizado', title: 'Pagos del rango' },
]

const PAGE_SIZE = 25

interface PaymentsResult {
  date_from?: string
  date_to?: string
  total_collected: number
  count: number
  breakdown: Record<string, number>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transactions: any[]
}
const EMPTY_RESULT: PaymentsResult = { total_collected: 0, count: 0, breakdown: {}, transactions: [] }
const MONTHS_PER_PERIOD: Partial<Record<Period, number>> = { month: 1, quarter: 3, semester: 6, year: 12 }

/** "AAAA-MM-DD" en hora local (sin pasar por UTC). */
function toISODate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** Desplaza la fecha de referencia un periodo hacia atrás (-1) o adelante (+1). */
function shiftRef(period: Period, ref: Date, dir: -1 | 1): Date {
  if (period === 'day') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + dir)
  if (period === 'week') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 7 * dir)
  const months = MONTHS_PER_PERIOD[period] ?? 0
  return new Date(ref.getFullYear(), ref.getMonth() + months * dir, 1)
}

export function PaymentsPage() {
  const [receiptLoadingMap, setReceiptLoadingMap] = useState<Record<string, boolean>>({})
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()

  const [period, setPeriod] = useState<Period>('day')
  const [refDate, setRefDate] = useState<Date>(() => new Date())
  const [customFrom, setCustomFrom] = useState(() => toISODate(new Date()))
  const [customTo, setCustomTo] = useState(() => toISODate(new Date()))
  const [method, setMethod] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  const isCustom = period === 'custom'
  const customInvalid = isCustom && (!customFrom || !customTo || customFrom > customTo)
  const todayISO = toISODate(new Date())
  const atPresent = !isCustom && toISODate(shiftRef(period, refDate, 1)) > todayISO

  const { data: cashData = EMPTY_RESULT, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['payments', period, toISODate(refDate), customFrom, customTo, method, search, page],
    enabled: !customInvalid,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<PaymentsResult> => {
      const params: Record<string, string | number> = { period, page, page_size: PAGE_SIZE }
      if (isCustom) {
        params.date_from = customFrom
        params.date_to = customTo
      } else {
        params.date = toISODate(refDate)
      }
      if (method) params.method = method
      if (search) params.search = search
      const { data } = await api.get('/payments', { params })
      return data
    },
  })

  const changePeriod = (next: Period) => {
    setPeriod(next)
    setRefDate(new Date())
    setPage(1)
  }

  const goTo = (dir: -1 | 1) => {
    setRefDate(shiftRef(period, refDate, dir))
    setPage(1)
  }

  // Descargar Recibo PDF
  const handleDownloadReceipt = async (paymentId: string) => {
    setReceiptLoadingMap(prev => ({ ...prev, [paymentId]: true }))
    try {
      const response = await api.get(`/payments/${paymentId}/receipt`, { responseType: 'blob' })
      const blob = new Blob([response.data], { type: 'application/pdf' })
      const url = window.URL.createObjectURL(blob)

      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', `recibo_${paymentId.substring(0, 8).toUpperCase()}.pdf`)
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      console.error(err)
      alert('Error al descargar el comprobante en PDF')
    } finally {
      setReceiptLoadingMap(prev => ({ ...prev, [paymentId]: false }))
    }
  }

  const { total_collected, breakdown, transactions } = cashData
  const count: number = cashData.count ?? 0
  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE))
  const periodTitle = PERIODS.find(p => p.id === period)?.title ?? 'Pagos'
  const rangeLabel = cashData.date_from
    ? (cashData.date_from === cashData.date_to
        ? formatDate(parseISODate(cashData.date_from), dateFormat)
        : `${formatDate(parseISODate(cashData.date_from), dateFormat)} – ${formatDate(parseISODate(cashData.date_to), dateFormat)}`)
    : ''

  const cashTotal = breakdown.cash ?? 0
  const transferTotal = breakdown.transfer ?? 0
  const cardTotal = breakdown.card ?? 0
  const depositTotal = breakdown.deposit ?? 0

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Wallet className="w-6 h-6 text-cyan-400 animate-pulse" />
            <span>Pagos</span>
          </h1>
        </div>
      </div>

      {/* Selector de periodo */}
      <div className="glass-card p-4 space-y-3">
        <div className="flex flex-wrap gap-2">
          {PERIODS.map(p => (
            <button
              key={p.id}
              onClick={() => changePeriod(p.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold border transition-all cursor-pointer ${
                period === p.id
                  ? 'bg-primary/20 text-primary border-primary/40'
                  : 'bg-secondary/30 text-muted-foreground border-border hover:text-foreground'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isCustom ? (
            <div className="flex items-center gap-2 text-xs">
              <input type="date" value={customFrom} max={todayISO}
                onChange={e => { setCustomFrom(e.target.value); setPage(1) }}
                className="input-field font-sans text-xs cursor-pointer" />
              <span className="text-muted-foreground">a</span>
              <input type="date" value={customTo} max={todayISO}
                onChange={e => { setCustomTo(e.target.value); setPage(1) }}
                className="input-field font-sans text-xs cursor-pointer" />
              {customInvalid && <span className="text-red-400">Rango de fechas inválido</span>}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button onClick={() => goTo(-1)} aria-label="Periodo anterior"
                className="p-1.5 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 cursor-pointer">
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold text-foreground min-w-[11rem] text-center">{rangeLabel || '…'}</span>
              <button onClick={() => goTo(1)} disabled={atPresent} aria-label="Periodo siguiente"
                className="p-1.5 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          <select value={method} onChange={e => { setMethod(e.target.value); setPage(1) }}
            className="input-field text-xs w-auto cursor-pointer">
            <option value="">Todos los métodos</option>
            <option value="cash">Efectivo</option>
            <option value="transfer">Transferencia</option>
            <option value="card">Tarjeta</option>
            <option value="deposit">Depósito</option>
          </select>

          <form
            onSubmit={e => { e.preventDefault(); setSearch(searchInput.trim()); setPage(1) }}
            className="relative"
          >
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={searchInput}
              onChange={e => {
                setSearchInput(e.target.value)
                if (e.target.value === '' && search) { setSearch(''); setPage(1) }
              }}
              placeholder="Buscar cliente…"
              className="input-field text-xs pl-8 w-48"
            />
          </form>
        </div>
      </div>

      {/* Grid de Totales en Glassmorphism */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* TOTAL GENERAL */}
        <div className="glass-card p-5 border border-primary/20 relative overflow-hidden bg-primary/5">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-primary block">Total Recaudado</span>
              <p className="text-2xl font-black text-foreground font-mono">${Number(total_collected).toFixed(2)}</p>
            </div>
            <div className="p-2 bg-primary/20 rounded-lg text-primary">
              <DollarSign className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4 flex items-center text-[10px] text-muted-foreground gap-1">
            <Clock className="w-3.5 h-3.5" /> {rangeLabel} · {count} {count === 1 ? 'pago' : 'pagos'}
          </div>
        </div>

        {/* EFECTIVO */}
        <div className="glass-card p-5 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-muted-foreground block">Efectivo</span>
              <p className="text-2xl font-black text-emerald-400 font-mono">${Number(cashTotal).toFixed(2)}</p>
            </div>
            <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-400">
              <Wallet className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* TRANSFERENCIA */}
        <div className="glass-card p-5 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-muted-foreground block">Transferencia Bancaria</span>
              <p className="text-2xl font-black text-brand-300 font-mono">${Number(transferTotal).toFixed(2)}</p>
            </div>
            <div className="p-2 bg-brand-500/10 rounded-lg text-brand-400">
              <Landmark className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* TARJETA */}
        <div className="glass-card p-5 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-muted-foreground block">Tarjeta Crédito / Débito</span>
              <p className="text-2xl font-black text-purple-400 font-mono">${Number(cardTotal).toFixed(2)}</p>
            </div>
            <div className="p-2 bg-purple-500/10 rounded-lg text-purple-400">
              <CreditCard className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* DEPOSITOS */}
        <div className="glass-card p-5 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-muted-foreground block">Depósitos en Cuenta</span>
              <p className="text-2xl font-black text-cyan-400 font-mono">${Number(depositTotal).toFixed(2)}</p>
            </div>
            <div className="p-2 bg-cyan-500/10 rounded-lg text-cyan-400">
              <ArrowUpRight className="w-5 h-5" />
            </div>
          </div>
        </div>
      </div>

      {/* Ledger del Historial de Cobros de Hoy */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
          <Calendar className="w-4 h-4" /> {periodTitle}
        </h3>

        {isLoading ? (
          <div className="text-center py-20 glass-card flex flex-col items-center justify-center gap-3 text-muted-foreground">
            <RefreshCw className="w-8 h-8 animate-spin text-primary" />
            <span className="text-sm font-medium">Consultando pagos...</span>
          </div>
        ) : transactions.length === 0 ? (
          <div className="text-center py-16 glass-card text-muted-foreground text-sm flex flex-col items-center gap-2">
            <DollarSign className="w-12 h-12 text-muted-foreground/30" />
            No hay pagos registrados en este periodo.
          </div>
        ) : (
          <div className="glass-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Cliente</th>
                    <th>Factura Relacionada</th>
                    <th>Método</th>
                    <th>Cobrado Por</th>
                    <th>Referencia / Notas</th>
                    <th>Monto</th>
                    <th className="text-right">Comprobante</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-secondary/20 transition-all text-sm">
                      <td className="font-mono text-xs text-muted-foreground">
                        {formatDate(tx.payment_date, dateFormat)} {formatTime(tx.payment_date, timeFormat)}
                      </td>
                      <td>
                        <Link
                          to={`/clients/${tx.client_id}`}
                          className="font-bold text-foreground hover:text-primary transition-colors flex items-center gap-1.5"
                        >
                          <User className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                          <span>{tx.client_name ?? 'Cliente N/A'}</span>
                        </Link>
                      </td>
                      <td>
                        <span className="text-xs bg-secondary/50 px-2 py-0.5 rounded border border-border text-foreground font-medium flex items-center gap-1.5 w-fit">
                          <FileText className="w-3 h-3 text-muted-foreground" />
                          <span>{tx.invoice_id ? 'Factura Mensual' : 'Abono'}</span>
                        </span>
                      </td>
                      <td className="capitalize font-medium text-foreground text-xs">{tx.method.replace("_", " ")}</td>
                      <td className="text-xs font-medium text-foreground">
                        <span className="text-muted-foreground">{tx.user_name ?? 'Sistema'}</span>
                      </td>
                      <td className="text-xs text-muted-foreground truncate max-w-xs">{tx.notes ?? '-'}</td>
                      <td className="font-black text-brand-300 font-mono text-base">${Number(tx.amount).toFixed(2)}</td>
                      <td className="text-right">
                        <button
                          disabled={receiptLoadingMap[tx.id]}
                          onClick={() => handleDownloadReceipt(tx.id)}
                          className="bg-primary/20 hover:bg-primary/30 text-primary border border-primary/30 font-semibold text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1.5 cursor-pointer transition-all disabled:opacity-50"
                        >
                          {receiptLoadingMap[tx.id] ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          <span>Comprobante PDF</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-border text-xs text-muted-foreground">
                <span>Página {page} de {totalPages} · {count} pagos</span>
                <div className="flex gap-2">
                  <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}
                    className="px-2.5 py-1 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                    Anterior
                  </button>
                  <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}
                    className="px-2.5 py-1 rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                    Siguiente
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
