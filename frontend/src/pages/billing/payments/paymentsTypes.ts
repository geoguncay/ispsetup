export type Period = 'day' | 'week' | 'month' | 'quarter' | 'semester' | 'year' | 'custom'

export interface PaymentAllocation {
  invoice_id: string
  period?: string | null
  amount: number
}

export interface PaymentTransaction {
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

export interface CollectorSummary {
  user_id: string | null
  user_name: string
  total: number
  count: number
}

export interface PaymentsResult {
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
