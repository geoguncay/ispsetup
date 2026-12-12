/**
 * InvoicesPage — Portal global de gestión de facturas con estética alineada a Reportes:
 * paginación y filtros en backend, saldos reales (incluyendo abonos parciales y notas de crédito),
 * desglose expandible, exportación Excel/CSV y acciones completas.
 */
import { Fragment, useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
  MoreHorizontal,
  Pencil,
  PlusCircle,
  Receipt,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  User,
} from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { useCurrencySymbol, useDateFormat } from '@/hooks/useDateFormat'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import { formatDate } from '@/lib/utils'
import { KpiCard, ReportHeader, useReportCatalogs } from '@/pages/reports/shared'
import { PaymentRegisterDialog } from '@/pages/billing/payments/PaymentRegisterDialog'
import { InvoiceCreateDialog } from '@/pages/billing/invoices/InvoiceCreateDialog'
import { InvoiceEditDialog } from '@/pages/billing/invoices/InvoiceEditDialog'
import {
  BillingConfirmDialog,
  type BillingConfirmRequest,
} from '@/pages/clients/profile/billing/BillingConfirmDialog'
import { CreditDialog } from '@/pages/clients/profile/billing/CollectionDialogs'
import { InvoiceRowDetail } from './InvoiceRowDetail'
import {
  formatCurrency,
  INVOICE_STATUS_META,
  type InvoiceListResponse,
  type InvoiceRow,
  type InvoiceSortField,
  type InvoiceStatusFilter,
  type InvoiceSummaryStats,
  type SortDirection,
} from './types'

const EMPTY_SUMMARY: InvoiceSummaryStats = {
  total_count: 0,
  billable_count: 0,
  total_billed: 0,
  total_collected: 0,
  total_pending: 0,
  total_overdue: 0,
  count_all: 0,
  count_pending: 0,
  count_partial: 0,
  count_overdue: 0,
  count_paid: 0,
  count_cancelled: 0,
}

const EMPTY_RESPONSE: InvoiceListResponse = {
  items: [],
  total: 0,
  page: 1,
  page_size: 25,
  summary: EMPTY_SUMMARY,
  periods: [],
}

const STATUS_TABS: {
  id: InvoiceStatusFilter
  label: string
  countKey: keyof InvoiceSummaryStats
}[] = [
  { id: 'all', label: 'Todas', countKey: 'count_all' },
  { id: 'pending', label: 'Pendientes', countKey: 'count_pending' },
  { id: 'partial', label: 'Parciales', countKey: 'count_partial' },
  { id: 'overdue', label: 'Vencidas', countKey: 'count_overdue' },
  { id: 'paid', label: 'Pagadas', countKey: 'count_paid' },
  { id: 'cancelled', label: 'Anuladas', countKey: 'count_cancelled' },
]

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

export function InvoicesPage() {
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'
  const dateFormat = useDateFormat()
  const currencySymbol = useCurrencySymbol()
  const { toasts, addToast, removeToast } = useToast()
  const money = (v: number) => formatCurrency(v, currencySymbol)

  const { sites, routers } = useReportCatalogs()

  // Filtros y paginación
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<InvoiceStatusFilter>('all')
  const [onlyOverdue, setOnlyOverdue] = useState(false)
  const [period, setPeriod] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortBy, setSortBy] = useState<InvoiceSortField>('issue_date')
  const [sortDir, setSortDir] = useState<SortDirection>('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  // UI interactiva
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'xlsx' | 'csv' | null>(null)
  const [pdfLoadingMap, setPdfLoadingMap] = useState<Record<string, boolean>>({})
  const [receiptLoadingMap, setReceiptLoadingMap] = useState<Record<string, boolean>>({})

  // Modales
  const [invoiceCreateOpen, setInvoiceCreateOpen] = useState(false)
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceRow | null>(null)
  const [editingInvoice, setEditingInvoice] = useState<InvoiceRow | null>(null)
  const [creditNoteInvoice, setCreditNoteInvoice] = useState<InvoiceRow | null>(null)
  const [confirmRequest, setConfirmRequest] = useState<BillingConfirmRequest | null>(null)

  // Debounce búsqueda
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Cerrar menú contextual al hacer clic fuera
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (!target.closest('[data-invoice-menu]')) {
        setOpenMenuId(null)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [])

  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const filterParams = useMemo(() => {
    const params: Record<string, string | number | boolean> = {
      sort_by: sortBy,
      sort_dir: sortDir,
    }
    if (statusFilter !== 'all') params.status = statusFilter
    if (onlyOverdue) params.overdue = true
    if (period) params.period = period
    if (siteId) params.site_id = siteId
    if (routerId) params.router_id = routerId
    if (dateFrom) params.date_from = dateFrom
    if (dateTo) params.date_to = dateTo
    if (search) params.search = search
    return params
  }, [statusFilter, onlyOverdue, period, siteId, routerId, dateFrom, dateTo, search, sortBy, sortDir])

  const hasActiveFilters = Boolean(
    search || statusFilter !== 'all' || onlyOverdue || period || siteId || routerId || dateFrom || dateTo,
  )

  const {
    data = EMPTY_RESPONSE,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['invoices-list', filterParams, page, pageSize],
    enabled: !invalidRange,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<InvoiceListResponse> => {
      const { data: res } = await api.get('/invoices/list', {
        params: { ...filterParams, page, page_size: pageSize },
      })
      return res
    },
  })

  const refreshInvoices = () => {
    queryClient.invalidateQueries({ queryKey: ['invoices-list'] })
    queryClient.invalidateQueries({ queryKey: ['invoices'] })
  }

  const resetFilters = () => {
    setSearchInput('')
    setSearch('')
    setStatusFilter('all')
    setOnlyOverdue(false)
    setPeriod('')
    setSiteId('')
    setRouterId('')
    setDateFrom('')
    setDateTo('')
    setPage(1)
  }

  const toggleSort = (field: InvoiceSortField) => {
    if (sortBy === field) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortBy(field)
      setSortDir('desc')
    }
    setPage(1)
  }

  const renderSortIcon = (field: InvoiceSortField) => {
    if (sortBy !== field) return <ArrowUpDown className="w-3 h-3 opacity-40" />
    return sortDir === 'asc'
      ? <ArrowUp className="w-3 h-3 text-primary" />
      : <ArrowDown className="w-3 h-3 text-primary" />
  }

  const handleDownloadInvoicePdf = async (inv: InvoiceRow) => {
    setPdfLoadingMap((prev) => ({ ...prev, [inv.id]: true }))
    try {
      const response = await api.get(`/invoices/${inv.id}/pdf`, { responseType: 'blob' })
      const fallback = `factura_${inv.period.replace('/', '-')}_${inv.id.slice(0, 8).toUpperCase()}.pdf`
      const filename = extractFilename(response.headers['content-disposition'], fallback)
      triggerBlobDownload(new Blob([response.data], { type: 'application/pdf' }), filename)
    } catch {
      addToast('No se pudo descargar el PDF de la factura.', 'error')
    } finally {
      setPdfLoadingMap((prev) => ({ ...prev, [inv.id]: false }))
    }
  }

  const handleDownloadReceipt = async (paymentId: string) => {
    if (!paymentId) return
    setReceiptLoadingMap((prev) => ({ ...prev, [paymentId]: true }))
    try {
      const response = await api.get(`/payments/${paymentId}/receipt`, { responseType: 'blob' })
      const fallback = `recibo_${paymentId.slice(0, 8).toUpperCase()}.pdf`
      const filename = extractFilename(response.headers['content-disposition'], fallback)
      triggerBlobDownload(new Blob([response.data], { type: 'application/pdf' }), filename)
    } catch {
      addToast('No se pudo descargar el comprobante de pago.', 'error')
    } finally {
      setReceiptLoadingMap((prev) => ({ ...prev, [paymentId]: false }))
    }
  }

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExporting(format)
    try {
      const response = await api.get('/invoices/export', {
        params: { ...filterParams, format },
        responseType: 'blob',
      })
      const mime = format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8'
      const filename = extractFilename(response.headers['content-disposition'], `facturas.${format}`)
      triggerBlobDownload(new Blob([response.data], { type: mime }), filename)
      addToast(`Archivo ${format === 'xlsx' ? 'Excel' : 'CSV'} descargado correctamente.`, 'success')
    } catch {
      addToast('Error al exportar las facturas.', 'error')
    } finally {
      setExporting(null)
    }
  }

  const requestVoidInvoice = (inv: InvoiceRow) => {
    setOpenMenuId(null)
    setConfirmRequest({
      title: `Anular factura ${inv.period}`,
      message: `La factura de ${inv.client_name ?? 'este cliente'} quedará anulada para auditoría. Los pagos dedicados solo a ella se anularán y el saldo a favor o pagos compartidos volverán al cliente.`,
      confirmLabel: 'Anular factura',
      withReason: true,
      run: async (reason) => {
        await api.post(`/invoices/${inv.id}/void`, { reason: reason.trim() || null })
        refreshInvoices()
      },
      successMessage: `Factura ${inv.period} anulada correctamente.`,
    })
  }

  const requestDeleteInvoice = (inv: InvoiceRow) => {
    setOpenMenuId(null)
    setConfirmRequest({
      title: `¿Eliminar factura ${inv.period}?`,
      message: `Se eliminará definitivamente la factura de ${inv.client_name ?? 'este cliente'} por ${money(inv.amount)}. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      run: async () => {
        await api.delete(`/invoices/${inv.id}`)
        refreshInvoices()
      },
      successMessage: `Factura ${inv.period} eliminada.`,
    })
  }

  const { items: invoices, total, summary, periods } = data
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const startRow = total === 0 ? 0 : (page - 1) * pageSize + 1
  const endRow = Math.min(page * pageSize, total)

  const periodBadge = period
    ? `Periodo ${period}`
    : dateFrom || dateTo
      ? `${dateFrom || 'Inicio'} — ${dateTo || 'Hoy'}`
      : undefined

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Gestión de Facturas"
        description="Emisión manual y mensual, control de saldos parciales, notas de crédito y descarga de documentos PDF."
        icon={Receipt}
        periodLabel={periodBadge}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null || total === 0 || invalidRange}
              onClick={() => handleExport('xlsx')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
            >
              {exporting === 'xlsx' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
              <span>Excel</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || total === 0 || invalidRange}
              onClick={() => handleExport('csv')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
            >
              {exporting === 'csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setInvoiceCreateOpen(true)}
              className="btn-primary !py-1.5 !px-3.5 text-xs"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Generar factura</span>
            </button>
          </div>
        }
      />

      {/* ── Filtros (estilo Reportes) ── */}
      <div className="glass-card p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Buscar</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cliente, cédula o concepto..."
                className="input-field !py-1.5 !pl-8 text-xs w-full"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Periodo</label>
            <select
              value={period}
              onChange={(e) => { setPeriod(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[140px]"
            >
              <option value="">Todos</option>
              {periods.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Sitio</label>
            <select
              value={siteId}
              onChange={(e) => { setSiteId(e.target.value); setRouterId(''); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[150px]"
            >
              <option value="">Todos</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Router</label>
            <select
              value={routerId}
              onChange={(e) => { setRouterId(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[150px]"
            >
              <option value="">Todos</option>
              {filteredRouters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
            <input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => { setDateFrom(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => { setDateTo(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs"
            />
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="btn-secondary !py-1.5 !px-2.5 text-xs"
              title="Limpiar filtros"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {invalidRange && (
          <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
        )}

        {/* Pestañas de estado + Solo vencidas */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((tab) => {
              const count = summary[tab.countKey]
              const active = statusFilter === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => { setStatusFilter(tab.id); setPage(1) }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                      : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[10px] opacity-80">{count}</span>
                </button>
              )
            })}
          </div>

          <button
            type="button"
            onClick={() => { setOnlyOverdue((v) => !v); setPage(1) }}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              onlyOverdue
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Solo vencidas</span>
          </button>
        </div>
      </div>

      {/* ── KPIs (KpiCard de Reportes) ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="Recaudado"
          value={money(summary.total_collected)}
          icon={CheckCircle2}
          accent="text-emerald-400"
          sublabel="Incluye abonos parciales"
        />
        <KpiCard
          label="Pendiente"
          value={money(summary.total_pending)}
          icon={Clock}
          accent="text-amber-400"
          sublabel={`${summary.count_pending + summary.count_partial} abierta${summary.count_pending + summary.count_partial === 1 ? '' : 's'} sin vencer`}
        />
        <KpiCard
          label="Vencido"
          value={money(summary.total_overdue)}
          icon={AlertTriangle}
          accent="text-rose-400"
          sublabel={`${summary.count_overdue} factura${summary.count_overdue === 1 ? '' : 's'} en mora`}
        />
        <KpiCard
          label="Total facturado"
          value={money(summary.total_billed)}
          icon={Receipt}
          sublabel={`${summary.billable_count} facturable${summary.billable_count === 1 ? '' : 's'} (sin anuladas)`}
        />
      </div>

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

      {/* Modales */}
      <PaymentRegisterDialog
        isOpen={selectedInvoice !== null}
        onClose={() => setSelectedInvoice(null)}
        invoice={
          selectedInvoice
            ? {
                id: selectedInvoice.id,
                client_name: selectedInvoice.client_name ?? 'Cliente',
                client_cedula: selectedInvoice.client_cedula ?? '',
                period: selectedInvoice.period,
                amount: selectedInvoice.amount,
                status: selectedInvoice.status,
                amount_paid: selectedInvoice.amount_paid,
                balance_due: selectedInvoice.balance_due,
              }
            : null
        }
        onSuccess={(payment) => {
          refreshInvoices()
          const extra = payment?.credit_amount > 0
            ? ` · ${money(payment.credit_amount)} acreditados como saldo a favor.`
            : ''
          addToast(`Cobro registrado correctamente${extra}`, 'success')
        }}
      />

      <InvoiceCreateDialog
        isOpen={invoiceCreateOpen}
        onClose={() => setInvoiceCreateOpen(false)}
        onSuccess={() => {
          refreshInvoices()
          addToast('Facturación actualizada correctamente.', 'success')
        }}
      />

      <InvoiceEditDialog
        isOpen={editingInvoice !== null}
        onClose={() => setEditingInvoice(null)}
        invoice={editingInvoice}
        onSuccess={() => {
          refreshInvoices()
          addToast('Factura actualizada correctamente.', 'success')
        }}
      />

      {creditNoteInvoice && (
        <CreditDialog
          target={{
            mode: 'credit_note',
            invoiceId: creditNoteInvoice.id,
            period: creditNoteInvoice.period,
            balanceDue: creditNoteInvoice.balance_due,
          }}
          onClose={() => setCreditNoteInvoice(null)}
          onSubmit={async (amount, reason) => {
            await api.post(
              `/clients/${creditNoteInvoice.client_id}/billing/invoices/${creditNoteInvoice.id}/credit-note`,
              { amount, reason },
            )
            refreshInvoices()
            addToast(`Nota de crédito por ${money(amount)} aplicada a la factura ${creditNoteInvoice.period}.`, 'success')
          }}
        />
      )}

      <BillingConfirmDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
        onDone={(msg) => addToast(msg, 'success')}
      />

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  )
}
