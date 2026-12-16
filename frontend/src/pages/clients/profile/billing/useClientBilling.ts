import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import type {
  BillingAuditEvent, BillingSummary, LedgerFilters, LedgerPage, MonthlyBillingPoint, PaymentPromise,
} from './types'

export interface CreditResult {
  movement_id: string
  amount: number
  credit_balance: number
  invoice_status: string | null
  invoice_balance_due: number | null
}

export interface CollectionSettings {
  late_fee_enabled: boolean
  late_fee_mode: 'fixed' | 'percent'
  late_fee_value: number
  late_fee_after_days: number
  promise_max_days: number
  reconnection_fee_enabled: boolean
  reconnection_fee_value: number
  early_termination_tax_rate: number
}

/** Recargo por mora y plazo de promesas (Ajustes → Facturación y cobros → Cobranza). */
export function useCollectionSettings() {
  return useQuery<CollectionSettings>({
    queryKey: ['collection-settings'],
    queryFn: async () => (await api.get('/settings/system/collection')).data,
    staleTime: 5 * 60_000,
  })
}

/**
 * Datos y acciones de la pestaña Facturación. Todas las claves cuelgan de ['client-invoices', id]:
 * el diálogo de cobro y las mutaciones de aquí invalidan ese prefijo y se refresca todo (también
 * la franja de KPIs del perfil, que comparte el resumen).
 */
export const billingKey = (id: string | undefined) => ['client-invoices', id] as const

export function useBillingSummary(id: string | undefined) {
  return useQuery<BillingSummary>({
    queryKey: [...billingKey(id), 'billing-summary'],
    queryFn: async () => (await api.get(`/clients/${id}/billing/summary`)).data,
    enabled: !!id,
  })
}

export function useBillingMonthly(id: string | undefined, months = 12) {
  return useQuery<MonthlyBillingPoint[]>({
    queryKey: [...billingKey(id), 'monthly', months],
    queryFn: async () => (await api.get(`/clients/${id}/billing/monthly`, { params: { months } })).data,
    enabled: !!id,
  })
}

export const LEDGER_PAGE_SIZE = 25

function ledgerParams(f: LedgerFilters, pageSize = LEDGER_PAGE_SIZE) {
  return {
    type: f.type === 'all' ? undefined : f.type,
    status: f.status || undefined,
    date_from: f.dateFrom || undefined,
    date_to: f.dateTo || undefined,
    q: f.q.trim() || undefined,
    page: f.page,
    page_size: pageSize,
  }
}

export function useBillingLedger(id: string | undefined, filters: LedgerFilters) {
  return useQuery<LedgerPage>({
    queryKey: [...billingKey(id), 'ledger', filters],
    queryFn: async () => (await api.get(`/clients/${id}/billing/ledger`, { params: ledgerParams(filters) })).data,
    enabled: !!id,
    placeholderData: (prev) => prev,
  })
}

/** Todas las filas del filtro actual (para exportar), en orden cronológico. */
export async function fetchAllLedger(id: string, filters: LedgerFilters): Promise<LedgerPage> {
  const params = { ...ledgerParams({ ...filters, page: 1 }, 500), order: 'asc' }
  return (await api.get(`/clients/${id}/billing/ledger`, { params })).data
}

export function useBillingAudit(id: string | undefined, ref: { invoiceId?: string | null; paymentId?: string | null }) {
  return useQuery<BillingAuditEvent[]>({
    queryKey: [...billingKey(id), 'audit', ref.invoiceId ?? null, ref.paymentId ?? null],
    queryFn: async () =>
      (await api.get(`/clients/${id}/billing/audit`, {
        params: { invoice_id: ref.invoiceId ?? undefined, payment_id: ref.paymentId ?? undefined },
      })).data,
    enabled: !!id && !!(ref.invoiceId || ref.paymentId),
  })
}

const errorDetail = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fallback

/** Mutaciones con el mensaje de error del backend; refrescan el reporte y el cliente al terminar. */
export function useBillingActions(id: string | undefined, onClientChanged: () => void) {
  const queryClient = useQueryClient()
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: billingKey(id) })
    queryClient.invalidateQueries({ queryKey: ['client-payments', id] })
    onClientChanged()
  }
  const options = { onSuccess: refresh }

  return {
    voidInvoice: useMutation({
      mutationFn: async ({ invoiceId, reason }: { invoiceId: string; reason?: string }) =>
        (await api.post(`/invoices/${invoiceId}/void`, { reason: reason?.trim() || null })).data,
      ...options,
    }),
    deleteInvoice: useMutation({
      mutationFn: async (invoiceId: string) => api.delete(`/invoices/${invoiceId}`),
      ...options,
    }),
    voidPayment: useMutation({
      mutationFn: async (paymentId: string) => (await api.post(`/payments/${paymentId}/void`)).data,
      ...options,
    }),
    addCredit: useMutation({
      mutationFn: async (body: { amount: number; description: string }) =>
        (await api.post(`/clients/${id}/billing/credits`, body)).data as CreditResult,
      ...options,
    }),
    creditNote: useMutation({
      mutationFn: async ({ invoiceId, ...body }: { invoiceId: string; amount: number; reason: string }) =>
        (await api.post(`/clients/${id}/billing/invoices/${invoiceId}/credit-note`, body)).data as CreditResult,
      ...options,
    }),
    voidCredit: useMutation({
      mutationFn: async (movementId: string) =>
        (await api.post(`/clients/${id}/billing/credits/${movementId}/void`)).data as CreditResult,
      ...options,
    }),
    createPromise: useMutation({
      mutationFn: async (body: { promised_date: string; amount: number | null; note: string | null }) =>
        (await api.post(`/clients/${id}/billing/promises`, body)).data as PaymentPromise,
      ...options,
    }),
    cancelPromise: useMutation({
      mutationFn: async (promiseId: string) =>
        (await api.post(`/clients/${id}/billing/promises/${promiseId}/cancel`)).data as PaymentPromise,
      ...options,
    }),
    applyCredit: useMutation({
      mutationFn: async () => (await api.post(`/clients/${id}/billing/apply-credit`)).data as { applied: number; credit_balance: number },
      ...options,
    }),
    errorDetail,
  }
}

/** Descarga el recibo PDF de un pago. */
export async function downloadReceipt(paymentId: string) {
  const response = await api.get(`/payments/${paymentId}/receipt`, { responseType: 'blob' })
  saveBlob(response.data, 'application/pdf', `recibo_${paymentId.substring(0, 8).toUpperCase()}.pdf`)
}

function saveBlob(data: BlobPart, type: string, filename: string) {
  const url = window.URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}

/** Descarga un archivo generado por el backend con el nombre que este propone (Content-Disposition). */
async function downloadFrom(path: string, params: Record<string, string | undefined>, fallback: string) {
  const response = await api.get(path, { params, responseType: 'blob' })
  const disposition = String(response.headers['content-disposition'] ?? '')
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? fallback
  saveBlob(response.data, String(response.headers['content-type'] ?? 'application/octet-stream'), filename)
}

export interface StatementRange { dateFrom: string; dateTo: string }

/** Estado de cuenta en PDF o Excel. Solo toma el rango de fechas: incluye todos los movimientos. */
export function downloadStatement(clientId: string, range: StatementRange, format: 'pdf' | 'xlsx') {
  return downloadFrom(`/clients/${clientId}/billing/statement`, {
    format, date_from: range.dateFrom || undefined, date_to: range.dateTo || undefined,
  }, `estado_cuenta.${format}`)
}

/** Factura en PDF con líneas, impuestos y pagos aplicados. */
export function downloadInvoicePdf(invoiceId: string) {
  return downloadFrom(`/invoices/${invoiceId}/pdf`, {}, 'factura.pdf')
}

export type SaveDocumentRequest =
  | { kind: 'invoice'; invoiceId: string }
  | { kind: 'statement'; range: StatementRange; format: 'pdf' | 'xlsx' }

/** Genera la factura o el estado de cuenta y lo guarda en Documentos del cliente. */
export function useSaveBillingDocument(id: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (req: SaveDocumentRequest) => {
      const body = req.kind === 'invoice'
        ? { kind: 'invoice', invoice_id: req.invoiceId }
        : { kind: 'statement', format: req.format, date_from: req.range.dateFrom || null, date_to: req.range.dateTo || null }
      return (await api.post(`/clients/${id}/billing/documents`, body)).data as { filename: string }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['client-documents', id] }),
  })
}
