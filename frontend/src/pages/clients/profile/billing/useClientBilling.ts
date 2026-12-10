import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import type { BillingAuditEvent, BillingSummary, LedgerFilters, LedgerPage, MonthlyBillingPoint } from './types'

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
  const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', `recibo_${paymentId.substring(0, 8).toUpperCase()}.pdf`)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}
