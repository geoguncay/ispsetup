/**
 * PaymentsPage — Pagos y Cierre de Caja con estética alineada a Reportes:
 * cobro rápido de ventanilla, métodos dinámicos, desglose por cobrador,
 * trazabilidad de facturas/saldo a favor, anulación y exportación PDF/Excel/CSV.
 */
import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { useCurrencySymbol, useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { usePaymentMethods } from '@/hooks/usePaymentMethods'
import { useToast } from '@/hooks/useToast'
import { formatDate } from '@/lib/utils'
import { formatCurrency } from '@/pages/billing/invoices/types'
import { type BillingConfirmRequest } from '@/pages/clients/profile/billing/BillingConfirmDialog'
import type { PaymentTransaction, PaymentsResult, Period } from './paymentsTypes'
import { EMPTY_RESULT, METHOD_ACCENTS, extractFilename, parseISODate, shiftRef, toISODate, triggerBlobDownload } from './paymentsUtils'
import { PaymentsHeaderSection } from './sections/PaymentsHeaderSection'
import { PaymentsFiltersSection } from './sections/PaymentsFiltersSection'
import { PaymentsKpisSection } from './sections/PaymentsKpisSection'
import { PaymentsCollectorsSection } from './sections/PaymentsCollectorsSection'
import { PaymentsTableSection } from './sections/PaymentsTableSection'
import { PaymentsModalsSection } from './sections/PaymentsModalsSection'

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
      <PaymentsHeaderSection
        customInvalid={customInvalid}
        exporting={exporting}
        handleExport={handleExport}
        rangeLabel={rangeLabel}
        setQuickPayOpen={setQuickPayOpen}
      />

      <PaymentsFiltersSection
        atPresent={atPresent}
        changePeriod={changePeriod}
        collectorId={collectorId}
        collectors={collectors}
        customFrom={customFrom}
        customInvalid={customInvalid}
        customTo={customTo}
        goTo={goTo}
        hasExtraFilters={hasExtraFilters}
        includeVoided={includeVoided}
        isCustom={isCustom}
        method={method}
        methods={methods}
        money={money}
        period={period}
        rangeLabel={rangeLabel}
        resetExtraFilters={resetExtraFilters}
        searchInput={searchInput}
        setCollectorId={setCollectorId}
        setCustomFrom={setCustomFrom}
        setCustomTo={setCustomTo}
        setIncludeVoided={setIncludeVoided}
        setMethod={setMethod}
        setPage={setPage}
        setSearchInput={setSearchInput}
        todayISO={todayISO}
        voided_count={voided_count}
      />

      <PaymentsKpisSection
        breakdownCards={breakdownCards}
        count={count}
        method={method}
        money={money}
        setMethod={setMethod}
        setPage={setPage}
        total_collected={total_collected}
        voided_count={voided_count}
        voided_total={voided_total}
      />

      <PaymentsCollectorsSection
        collectorId={collectorId}
        collectors={collectors}
        money={money}
        setCollectorId={setCollectorId}
        setPage={setPage}
      />

      <PaymentsTableSection
        dateFormat={dateFormat}
        endRow={endRow}
        handleDownloadReceipt={handleDownloadReceipt}
        hasExtraFilters={hasExtraFilters}
        isAdmin={isAdmin}
        isLoading={isLoading}
        labelFor={labelFor}
        listTotal={listTotal}
        money={money}
        page={page}
        pageSize={pageSize}
        receiptLoadingMap={receiptLoadingMap}
        requestVoidPayment={requestVoidPayment}
        resetExtraFilters={resetExtraFilters}
        setPage={setPage}
        setPageSize={setPageSize}
        startRow={startRow}
        timeFormat={timeFormat}
        totalPages={totalPages}
        transactions={transactions}
      />

      <PaymentsModalsSection
        addToast={addToast}
        confirmRequest={confirmRequest}
        money={money}
        quickPayOpen={quickPayOpen}
        refreshPayments={refreshPayments}
        removeToast={removeToast}
        setConfirmRequest={setConfirmRequest}
        setQuickPayOpen={setQuickPayOpen}
        toasts={toasts}
      />
    </div>
  )
}
