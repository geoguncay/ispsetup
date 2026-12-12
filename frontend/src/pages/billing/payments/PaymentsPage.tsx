/**
 * PaymentsPage — Pagos y Cierre de Caja con estética alineada a Reportes:
 * cobro rápido de ventanilla, métodos dinámicos, desglose por cobrador,
 * trazabilidad de facturas/saldo a favor, anulación y exportación PDF/Excel/CSV.
 */
import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  ArrowUpRight,
  Ban,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  DollarSign,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Loader2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  User,
  Users,
  Wallet,
} from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { useCurrencySymbol, useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { usePaymentMethods } from '@/hooks/usePaymentMethods'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import { formatDate, formatTime } from '@/lib/utils'
import { KpiCard, ReportHeader } from '@/pages/reports/shared'
import { formatCurrency } from '@/pages/billing/invoices/types'
import {
  BillingConfirmDialog,
  type BillingConfirmRequest,
} from '@/pages/clients/profile/billing/BillingConfirmDialog'
import { QuickPaymentDialog } from './QuickPaymentDialog'

type Period = 'day' | 'week' | 'month' | 'quarter' | 'semester' | 'year' | 'custom'

const PERIODS: { id: Period; label: string }[] = [
  { id: 'day', label: 'Hoy' },
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mes' },
  { id: 'quarter', label: 'Trimestre' },
  { id: 'semester', label: 'Semestre' },
  { id: 'year', label: 'Año' },
  { id: 'custom', label: 'Personalizado' },
]

interface PaymentAllocation {
  invoice_id: string
  period?: string | null
  amount: number
}

interface PaymentTransaction {
  id: string
  client_id: string
  invoice_id: string | null
  user_id: string | null
  amount: number
  payment_date: string
  method: string
  status: string
  notes: string | null
  client_name: string | null
  client_cedula: string | null
  user_name: string | null
  allocations: PaymentAllocation[]
  credit_amount: number
}

interface CollectorSummary {
  user_id: string | null
  user_name: string
  total: number
  count: number
}

interface PaymentsResult {
  date_from?: string
  date_to?: string
  total_collected: number
  count: number
  voided_count: number
  voided_total: number
  breakdown: Record<string, number>
  collectors: CollectorSummary[]
  transactions: PaymentTransaction[]
}

const EMPTY_RESULT: PaymentsResult = {
  total_collected: 0,
  count: 0,
  voided_count: 0,
  voided_total: 0,
  breakdown: {},
  collectors: [],
  transactions: [],
}

const MONTHS_PER_PERIOD: Partial<Record<Period, number>> = {
  month: 1,
  quarter: 3,
  semester: 6,
  year: 12,
}

const METHOD_ACCENTS: Record<
  string,
  { accent: string; icon: React.ComponentType<{ className?: string }> }
> = {
  cash: { accent: 'text-emerald-400', icon: Wallet },
  transfer: { accent: 'text-brand-300', icon: Landmark },
  card: { accent: 'text-purple-400', icon: CreditCard },
  deposit: { accent: 'text-cyan-400', icon: ArrowUpRight },
}

function toISODate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function shiftRef(period: Period, ref: Date, dir: -1 | 1): Date {
  if (period === 'day') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + dir)
  if (period === 'week') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 7 * dir)
  const months = MONTHS_PER_PERIOD[period] ?? 0
  return new Date(ref.getFullYear(), ref.getMonth() + months * dir, 1)
}

function extractFilename(header: string | undefined, fallback: string): string {
  if (!header) return fallback
  const match = header.match(/filename="?([^";]+)"?/i)
  return match?.[1] ?? fallback
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}

export function PaymentsPage() {
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const currencySymbol = useCurrencySymbol()
  const { methods, labelFor } = usePaymentMethods()
  const { toasts, addToast, removeToast } = useToast()
  const money = (v: number) => formatCurrency(v, currencySymbol)

  // Filtros
  const [period, setPeriod] = useState<Period>('day')
  const [refDate, setRefDate] = useState<Date>(() => new Date())
  const [customFrom, setCustomFrom] = useState(() => toISODate(new Date()))
  const [customTo, setCustomTo] = useState(() => toISODate(new Date()))
  const [method, setMethod] = useState('')
  const [collectorId, setCollectorId] = useState('')
  const [includeVoided, setIncludeVoided] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  // UI interactiva
  const [quickPayOpen, setQuickPayOpen] = useState(false)
  const [confirmRequest, setConfirmRequest] = useState<BillingConfirmRequest | null>(null)
  const [receiptLoadingMap, setReceiptLoadingMap] = useState<Record<string, boolean>>({})
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | 'csv' | null>(null)

  // Debounce búsqueda
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(t)
  }, [searchInput])

  const isCustom = period === 'custom'
  const customInvalid = isCustom && (!customFrom || !customTo || customFrom > customTo)
  const todayISO = toISODate(new Date())
  const atPresent = !isCustom && toISODate(shiftRef(period, refDate, 1)) > todayISO

  const queryParams = useMemo(() => {
    const params: Record<string, string | number | boolean> = { period }
    if (isCustom) {
      params.date_from = customFrom
      params.date_to = customTo
    } else {
      params.date = toISODate(refDate)
    }
    if (method) params.method = method
    if (collectorId) params.user_id = collectorId
    if (search) params.search = search
    if (includeVoided) params.include_voided = true
    return params
  }, [period, isCustom, customFrom, customTo, refDate, method, collectorId, search, includeVoided])

  const {
    data: cashData = EMPTY_RESULT,
    isLoading,
  } = useQuery({
    queryKey: ['payments', queryParams, page, pageSize],
    enabled: !customInvalid,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<PaymentsResult> => {
      const { data } = await api.get('/payments', {
        params: { ...queryParams, page, page_size: pageSize },
      })
      return data
    },
  })

  const refreshPayments = () => {
    queryClient.invalidateQueries({ queryKey: ['payments'] })
    queryClient.invalidateQueries({ queryKey: ['invoices-list'] })
    queryClient.invalidateQueries({ queryKey: ['invoices'] })
  }

  const changePeriod = (next: Period) => {
    setPeriod(next)
    setRefDate(new Date())
    setPage(1)
  }

  const goTo = (dir: -1 | 1) => {
    setRefDate(shiftRef(period, refDate, dir))
    setPage(1)
  }

  const hasExtraFilters = Boolean(method || collectorId || search || includeVoided)
  const resetExtraFilters = () => {
    setMethod('')
    setCollectorId('')
    setSearchInput('')
    setSearch('')
    setIncludeVoided(false)
    setPage(1)
  }

  const handleDownloadReceipt = async (paymentId: string) => {
    setReceiptLoadingMap((prev) => ({ ...prev, [paymentId]: true }))
    try {
      const response = await api.get(`/payments/${paymentId}/receipt`, { responseType: 'blob' })
      const fallback = `recibo_${paymentId.slice(0, 8).toUpperCase()}.pdf`
      const filename = extractFilename(response.headers['content-disposition'], fallback)
      triggerBlobDownload(new Blob([response.data], { type: 'application/pdf' }), filename)
    } catch {
      addToast('Error al descargar el comprobante en PDF.', 'error')
    } finally {
      setReceiptLoadingMap((prev) => ({ ...prev, [paymentId]: false }))
    }
  }

  const handleExport = async (format: 'pdf' | 'xlsx' | 'csv') => {
    setExporting(format)
    try {
      const response = await api.get('/payments/export', {
        params: { ...queryParams, format },
        responseType: 'blob',
      })
      const mimeMap = {
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        csv: 'text/csv; charset=utf-8',
      }
      const fallback = format === 'csv' ? 'pagos.csv' : `cierre_caja.${format}`
      const filename = extractFilename(response.headers['content-disposition'], fallback)
      triggerBlobDownload(new Blob([response.data], { type: mimeMap[format] }), filename)
      addToast(
        `Archivo ${format === 'pdf' ? 'PDF' : format === 'xlsx' ? 'Excel' : 'CSV'} descargado correctamente.`,
        'success',
      )
    } catch {
      addToast('No se pudo exportar el cierre de caja.', 'error')
    } finally {
      setExporting(null)
    }
  }

  const requestVoidPayment = (tx: PaymentTransaction) => {
    setConfirmRequest({
      title: `¿Anular pago de ${money(tx.amount)}?`,
      message: `El pago de ${tx.client_name ?? 'este cliente'} dejará de contar en Caja y sus facturas volverán a reflejar el saldo pendiente. Si el pago generó saldo a favor ya utilizado, la anulación será rechazada.`,
      confirmLabel: 'Anular pago',
      run: async () => {
        await api.post(`/payments/${tx.id}/void`)
        refreshPayments()
      },
      successMessage: 'Pago anulado correctamente.',
    })
  }

  const { total_collected, count, voided_count, voided_total, breakdown, collectors, transactions } = cashData
  const listTotal = includeVoided ? count + voided_count : count
  const totalPages = Math.max(1, Math.ceil(listTotal / pageSize))
  const startRow = listTotal === 0 ? 0 : (page - 1) * pageSize + 1
  const endRow = Math.min(page * pageSize, listTotal)
  const rangeLabel = cashData.date_from
    ? cashData.date_from === cashData.date_to
      ? formatDate(parseISODate(cashData.date_from), dateFormat)
      : `${formatDate(parseISODate(cashData.date_from), dateFormat)} — ${formatDate(parseISODate(cashData.date_to ?? cashData.date_from), dateFormat)}`
    : ''

  const breakdownCards = useMemo(() => {
    const standardOrder = ['cash', 'transfer', 'card', 'deposit']
    const extras = Object.entries(breakdown)
      .filter(([key, val]) => !standardOrder.includes(key) && val > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([key]) => key)
    const keys = [...standardOrder, ...extras]
    return keys.map((key) => ({
      key,
      label: labelFor(key),
      total: Number(breakdown[key] ?? 0),
      style: METHOD_ACCENTS[key] ?? { accent: 'text-sky-400', icon: Sparkles },
    }))
  }, [breakdown, labelFor])

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Pagos y Caja"
        description="Cobro rápido de ventanilla, desglose por método y cobrador, y cierre de caja descargable."
        icon={DollarSign}
        periodLabel={rangeLabel || undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('pdf')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
              title="Descargar Cierre de Caja en PDF"
            >
              {exporting === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>PDF</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('xlsx')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
              title="Descargar Excel con Pagos y Resumen de Caja"
            >
              {exporting === 'xlsx' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
              <span>Excel</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('csv')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
            >
              {exporting === 'csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setQuickPayOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs py-1.5 px-3.5 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Registrar cobro</span>
            </button>
          </div>
        }
      />

      {/* ── Filtros (estilo Reportes) ── */}
      <div className="glass-card p-4 space-y-3">
        {/* Fila 1: Periodo + navegación */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {PERIODS.map((p) => {
              const active = period === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => changePeriod(p.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                      : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                  }`}
                >
                  {p.label}
                </button>
              )
            })}
          </div>

          {!isCustom && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => goTo(-1)}
                aria-label="Periodo anterior"
                className="p-1.5 rounded-md border border-border/60 bg-secondary/20 hover:bg-secondary/50 text-foreground cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-medium text-foreground min-w-[9.5rem] text-center font-mono">
                {rangeLabel || '…'}
              </span>
              <button
                type="button"
                onClick={() => goTo(1)}
                disabled={atPresent}
                aria-label="Periodo siguiente"
                className="p-1.5 rounded-md border border-border/60 bg-secondary/20 hover:bg-secondary/50 text-foreground cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Fila 2: Campos etiquetados compactos */}
        <div className="flex flex-wrap items-end gap-2 pt-1 border-t border-border/40">
          {isCustom && (
            <>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
                <input
                  type="date"
                  value={customFrom}
                  max={todayISO}
                  onChange={(e) => { setCustomFrom(e.target.value); setPage(1) }}
                  className="input-field !py-1.5 text-xs"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
                <input
                  type="date"
                  value={customTo}
                  max={todayISO}
                  onChange={(e) => { setCustomTo(e.target.value); setPage(1) }}
                  className="input-field !py-1.5 text-xs"
                />
              </div>
            </>
          )}

          <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Buscar</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cliente, cédula o referencia..."
                className="input-field !py-1.5 !pl-8 text-xs w-full"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Método</label>
            <select
              value={method}
              onChange={(e) => { setMethod(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[160px]"
            >
              <option value="">Todos</option>
              {methods.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Cobrador</label>
            <select
              value={collectorId}
              onChange={(e) => { setCollectorId(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[180px]"
            >
              <option value="">Todos</option>
              {collectors
                .filter((c) => Boolean(c.user_id))
                .map((c) => (
                  <option key={c.user_id!} value={c.user_id!}>
                    {c.user_name} ({money(c.total)})
                  </option>
                ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => { setIncludeVoided((v) => !v); setPage(1) }}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              includeVoided
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
            }`}
          >
            <Ban className="w-3.5 h-3.5" />
            <span>Anulados{voided_count > 0 ? ` (${voided_count})` : ''}</span>
          </button>

          {hasExtraFilters && (
            <button
              type="button"
              onClick={resetExtraFilters}
              className="btn-secondary !py-1.5 !px-2.5 text-xs"
              title="Limpiar filtros"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {customInvalid && (
          <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
        )}
      </div>

      {/* ── KPIs (estilo KpiCard de Reportes) ── */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard
          label="Total Recaudado"
          value={money(Number(total_collected))}
          icon={DollarSign}
          accent="text-emerald-400"
          sublabel={
            voided_count > 0
              ? `${count} pago${count === 1 ? '' : 's'} · ${voided_count} anulado${voided_count === 1 ? '' : 's'} (${money(voided_total)})`
              : `${count} ${count === 1 ? 'pago vigente' : 'pagos vigentes'}`
          }
        />

        {breakdownCards.map((card) => {
          const Icon = card.style.icon
          const isActive = method === card.key
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => { setMethod(isActive ? '' : card.key); setPage(1) }}
              className={`glass-card p-4 flex flex-col justify-between text-left transition-all cursor-pointer hover:border-brand-500/40 ${
                isActive ? 'ring-1 ring-brand-400/60 border-brand-500/50 bg-brand-500/5' : ''
              }`}
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground min-w-0">
                <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">{card.label}</span>
              </div>
              <div className={`text-lg sm:text-xl font-bold mt-1.5 font-mono ${card.style.accent}`}>
                {money(card.total)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1 truncate">
                {total_collected > 0
                  ? `${((card.total / total_collected) * 100).toFixed(1)}% del total`
                  : '0.0% del total'}
              </p>
            </button>
          )
        })}
      </div>

      {/* ── Resumen por cobrador ── */}
      {collectors.length > 0 && (
        <div className="glass-card px-4 py-2.5 flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5 mr-1">
            <Users className="w-3.5 h-3.5 text-brand-400" />
            Por cobrador:
          </span>
          {collectors.map((col) => {
            const clickable = Boolean(col.user_id)
            const active = clickable && collectorId === col.user_id
            return (
              <button
                key={col.user_id ?? 'system'}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (!col.user_id) return
                  setCollectorId(active ? '' : col.user_id)
                  setPage(1)
                }}
                className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-xs border transition-colors ${
                  active
                    ? 'bg-brand-500/20 border-brand-500/40 text-brand-300'
                    : clickable
                      ? 'bg-secondary/20 border-border/50 text-muted-foreground hover:text-foreground hover:bg-secondary/40 cursor-pointer'
                      : 'bg-secondary/10 border-border/40 text-muted-foreground cursor-default'
                }`}
              >
                <span className="font-medium text-foreground">{col.user_name}</span>
                <span className="font-mono font-bold text-emerald-400">{money(col.total)}</span>
                <span className="text-[10px] text-muted-foreground">({col.count})</span>
              </button>
            )
          })}
        </div>
      )}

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

      {/* Modales */}
      <QuickPaymentDialog
        isOpen={quickPayOpen}
        onClose={() => setQuickPayOpen(false)}
        onSuccess={(payment) => {
          refreshPayments()
          const creditPart = payment.credit_amount && payment.credit_amount > 0
            ? ` · ${money(payment.credit_amount)} a favor`
            : ''
          addToast(
            `Cobro de ${money(payment.amount)} registrado${payment.client_name ? ` para ${payment.client_name}` : ''}${creditPart}.`,
            'success',
          )
        }}
      />

      <BillingConfirmDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
        onDone={(msg) => addToast(msg, 'success')}
      />

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  )
}
