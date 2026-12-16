/** Tipos del reporte de facturación del cliente (`/clients/{id}/billing/*`). */

export interface BillingLineItem {
  description: string
  kind: string
  amount: number
  tax_amount: number
  discount_amount?: number
  discount_label?: string | null
}

export interface BillingSummary {
  generated_at: string
  /** Positivo: el cliente debe; negativo: saldo a favor neto. */
  account_balance: number
  open_balance: number
  open_invoices: number
  next_due_date: string | null
  overdue_balance: number
  overdue_invoices: number
  oldest_overdue_days: number
  credit_balance: number
  aging: { current: number; d1_30: number; d31_60: number; d61_90: number; d90_plus: number }
  billing_stopped: boolean
  next_invoice: {
    period: string
    issue_date: string
    due_date: string
    amount: number
    subtotal: number
    tax: number
    is_prorated: boolean
    plan_name: string
    items: BillingLineItem[]
  } | null
  estimated_suspension: { date: string; invoice_id: string; period: string; postponed_by_promise: boolean } | null
  promise: PaymentPromise | null
  promises: PaymentPromise[]
  window_months: number
  on_time_pct: number | null
  invoices_measured: number
  avg_days_late: number | null
  invoiced_in_window: number
  paid_in_window: number
  payments_in_window: number
  last_payment: { id: string; date: string; amount: number; method: string } | null
  preferred_method: string | null
  lifetime_invoiced: number
  lifetime_paid: number
  average_invoice: number
  months_as_client: number | null
}

export interface PaymentPromise {
  id: string
  promised_date: string
  amount: number | null
  note: string | null
  status: 'active' | 'kept' | 'broken' | 'cancelled'
  overdue_at_creation: number
  created_at: string
  resolved_at: string | null
  user_name: string | null
}

export const PROMISE_STATUS: Record<PaymentPromise['status'], { label: string; className: string }> = {
  active: { label: 'Vigente', className: 'bg-sky-500/10 text-sky-400 border-sky-500/25' },
  kept: { label: 'Cumplida', className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25' },
  broken: { label: 'Incumplida', className: 'bg-rose-500/10 text-rose-400 border-rose-500/25' },
  cancelled: { label: 'Cancelada', className: 'bg-slate-500/10 text-slate-400 border-slate-500/25' },
}

export type LedgerType = 'invoice' | 'payment' | 'credit' | 'event'

export interface LedgerEntry {
  id: string
  type: LedgerType
  date: string
  document: string
  description: string
  charge: number
  credit: number
  balance_after: number
  status: string | null
  affects_balance: boolean
  invoice_id: string | null
  payment_id: string | null
  detail: Record<string, any>
}

export interface LedgerPage {
  opening_balance: number
  closing_balance: number
  totals: { charges: number; credits: number }
  total: number
  page: number
  page_size: number
  entries: LedgerEntry[]
}

export interface LedgerFilters {
  type: LedgerType | 'all'
  status: string
  dateFrom: string
  dateTo: string
  q: string
  page: number
}

export interface MonthlyBillingPoint {
  month: string
  invoiced: number
  invoices: number
  paid: number
  payments: number
  credits: number
  balance_end: number
}

export interface BillingAuditEvent {
  action: string
  created_at: string
  user_name: string | null
  summary: string | null
  entity_type: string
  entity_id: string
}

export const METHOD_LABELS: Record<string, string> = {
  cash: 'Efectivo', transfer: 'Transferencia', card: 'Tarjeta', deposit: 'Depósito',
}

export const INVOICE_STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: 'Pendiente', className: 'bg-amber-500/10 text-amber-400 border-amber-500/25' },
  partial: { label: 'Parcial', className: 'bg-amber-500/10 text-amber-400 border-amber-500/25' },
  overdue: { label: 'Vencida', className: 'bg-rose-500/10 text-rose-400 border-rose-500/25' },
  paid: { label: 'Pagada', className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25' },
  cancelled: { label: 'Anulada', className: 'bg-slate-500/10 text-slate-400 border-slate-500/25' },
  completed: { label: 'Aplicado', className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25' },
  adjustment: { label: 'A favor', className: 'bg-sky-500/10 text-sky-400 border-sky-500/25' },
  manual: { label: 'Abono', className: 'bg-sky-500/10 text-sky-400 border-sky-500/25' },
  credit_note: { label: 'Nota crédito', className: 'bg-violet-500/10 text-violet-300 border-violet-500/25' },
  suspended: { label: 'Suspendido', className: 'bg-rose-500/10 text-rose-400 border-rose-500/25' },
  reactivated: { label: 'Reactivado', className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25' },
}

export const money = (v: number | null | undefined) => `$${Number(v ?? 0).toFixed(2)}`

/** Mensaje de error de la API (`detail`) o el texto por defecto. */
export const errorText = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
    ? String((err as { response: { data: { detail: unknown } } }).response.data.detail)
    : fallback
