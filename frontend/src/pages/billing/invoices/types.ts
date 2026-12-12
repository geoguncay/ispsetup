/**
 * Tipos y metadatos de presentación para la gestión global de facturas.
 */

export type InvoiceStatus = 'pending' | 'partial' | 'overdue' | 'paid' | 'cancelled'
export type InvoiceStatusFilter = 'all' | InvoiceStatus
export type InvoiceSortField = 'issue_date' | 'due_date' | 'amount' | 'balance_due' | 'client'
export type SortDirection = 'asc' | 'desc'

export interface InvoiceItemRow {
  id: string
  position: number
  kind: string
  description: string
  quantity: number
  unit_price: number
  amount: number
  tax_rate: number
  tax_amount: number
  period_start: string | null
  period_end: string | null
}

export interface InvoiceAllocationRow {
  payment_id: string
  amount: number
  payment_date: string | null
  method: string | null
  status: string | null
}

export interface InvoiceCreditNoteRow {
  id: string
  amount: number
  description: string | null
  created_at: string | null
}

export interface InvoiceRow {
  id: string
  client_id: string
  plan_id: string | null
  period: string
  amount: number
  issue_date: string
  due_date: string
  status: InvoiceStatus
  created_at: string
  concept: string | null
  client_name: string | null
  client_cedula: string | null
  router_name: string | null
  plan_name: string | null
  payment_id: string | null
  amount_paid: number
  balance_due: number
  paid_at: string | null
  overdue_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  items: InvoiceItemRow[]
  allocations: InvoiceAllocationRow[]
  credit_notes: InvoiceCreditNoteRow[]
  credit_applied: number
}

export interface InvoiceSummaryStats {
  total_count: number
  billable_count: number
  total_billed: number
  total_collected: number
  total_pending: number
  total_overdue: number
  count_all: number
  count_pending: number
  count_partial: number
  count_overdue: number
  count_paid: number
  count_cancelled: number
}

export interface InvoiceListResponse {
  items: InvoiceRow[]
  total: number
  page: number
  page_size: number
  summary: InvoiceSummaryStats
  periods: string[]
}

export const INVOICE_STATUS_META: Record<
  InvoiceStatus,
  { label: string; badgeClass: string }
> = {
  paid: {
    label: 'Pagada',
    badgeClass: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
  },
  pending: {
    label: 'Pendiente',
    badgeClass: 'bg-amber-500/10 text-amber-400 border-amber-500/25',
  },
  partial: {
    label: 'Parcial',
    badgeClass: 'bg-sky-500/10 text-sky-400 border-sky-500/25',
  },
  overdue: {
    label: 'Vencida',
    badgeClass: 'bg-rose-500/10 text-rose-400 border-rose-500/25',
  },
  cancelled: {
    label: 'Anulada',
    badgeClass: 'bg-slate-500/10 text-slate-400 border-slate-500/25',
  },
}

export const ITEM_KIND_LABELS: Record<string, string> = {
  plan: 'Plan',
  service: 'Servicio',
  one_time: 'Cargo único',
  proration: 'Prorrateo',
  adjustment: 'Ajuste',
  late_fee: 'Recargo mora',
  manual: 'Manual',
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  deposit: 'Depósito',
}

export function formatPaymentMethod(method: string | null | undefined): string {
  if (!method) return 'Otro'
  const key = method.toLowerCase()
  return PAYMENT_METHOD_LABELS[key] ?? method.replace(/_/g, ' ')
}

export function formatCurrency(value: number, symbol = '$'): string {
  const num = Number.isFinite(value) ? value : 0
  return `${symbol}${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
