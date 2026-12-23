/**
 * InvoicesPage — Portal global de gestión de facturas con estética alineada a Reportes:
 * paginación y filtros en backend, saldos reales (incluyendo abonos parciales y notas de crédito),
 * desglose expandible, exportación Excel/CSV y acciones completas.
 */
import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FileSpreadsheet, Loader2, PlusCircle, Receipt } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { useCurrencySymbol, useDateFormat } from '@/hooks/useDateFormat'
import { useToast } from '@/hooks/useToast'
import { ReportHeader, useReportCatalogs } from '@/pages/reports/shared'
import { type BillingConfirmRequest } from '@/pages/clients/profile/billing/BillingConfirmDialog'
import { InvoicesFiltersSection } from './sections/InvoicesFiltersSection'
import { InvoicesKpisSection } from './sections/InvoicesKpisSection'
import { InvoicesTableSection } from './sections/InvoicesTableSection'
import { InvoicesModalsSection } from './sections/InvoicesModalsSection'
import { formatCurrency, type InvoiceListResponse, type InvoiceRow, type InvoiceSortField, type InvoiceStatusFilter, type InvoiceSummaryStats, type SortDirection } from './types'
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

      <InvoicesFiltersSection
        setPeriod={setPeriod}
        searchInput={searchInput}
        setSearchInput={setSearchInput}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        onlyOverdue={onlyOverdue}
        setOnlyOverdue={setOnlyOverdue}
        period={period}
        periods={periods}
        siteId={siteId}
        setSiteId={setSiteId}
        routerId={routerId}
        setRouterId={setRouterId}
        dateFrom={dateFrom}
        setDateFrom={setDateFrom}
        dateTo={dateTo}
        setDateTo={setDateTo}
        sites={sites}
        filteredRouters={filteredRouters}
        hasActiveFilters={hasActiveFilters}
        invalidRange={invalidRange}
        resetFilters={resetFilters}
        setPage={setPage}
        summary={summary}
      />

      <InvoicesKpisSection
        summary={summary}
        money={money}
      />

      <InvoicesTableSection
        hasActiveFilters={hasActiveFilters}
        resetFilters={resetFilters}
        setPage={setPage}
        page={page}
        pageSize={pageSize}
        setPageSize={setPageSize}
        money={money}
        invoices={invoices}
        total={total}
        startRow={startRow}
        endRow={endRow}
        totalPages={totalPages}
        isLoading={isLoading}
        error={error}
        isAdmin={isAdmin}
        currencySymbol={currencySymbol}
        dateFormat={dateFormat}
        expandedId={expandedId}
        setExpandedId={setExpandedId}
        openMenuId={openMenuId}
        setOpenMenuId={setOpenMenuId}
        pdfLoadingMap={pdfLoadingMap}
        receiptLoadingMap={receiptLoadingMap}
        handleDownloadInvoicePdf={handleDownloadInvoicePdf}
        handleDownloadReceipt={handleDownloadReceipt}
        renderSortIcon={renderSortIcon}
        toggleSort={toggleSort}
        requestDeleteInvoice={requestDeleteInvoice}
        requestVoidInvoice={requestVoidInvoice}
        setSelectedInvoice={setSelectedInvoice}
        setEditingInvoice={setEditingInvoice}
        setCreditNoteInvoice={setCreditNoteInvoice}
      />

      <InvoicesModalsSection
        money={money}
        setSelectedInvoice={setSelectedInvoice}
        selectedInvoice={selectedInvoice}
        setEditingInvoice={setEditingInvoice}
        editingInvoice={editingInvoice}
        setCreditNoteInvoice={setCreditNoteInvoice}
        creditNoteInvoice={creditNoteInvoice}
        invoiceCreateOpen={invoiceCreateOpen}
        setInvoiceCreateOpen={setInvoiceCreateOpen}
        confirmRequest={confirmRequest}
        setConfirmRequest={setConfirmRequest}
        refreshInvoices={refreshInvoices}
        addToast={addToast}
        removeToast={removeToast}
        toasts={toasts}
      />
    </div>
  )
}
