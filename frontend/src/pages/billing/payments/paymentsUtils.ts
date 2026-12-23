/**
 * Constantes y utilidades de la página de pagos (fechas, periodos, exportación).
 */
import { ArrowUpRight, CreditCard, Landmark, Wallet } from 'lucide-react'
import type { Period, PaymentsResult } from './paymentsTypes'
export const PERIODS: { id: Period; label: string }[] = [
  { id: 'day', label: 'Hoy' },
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mes' },
  { id: 'quarter', label: 'Trimestre' },
  { id: 'semester', label: 'Semestre' },
  { id: 'year', label: 'Año' },
  { id: 'custom', label: 'Personalizado' },
]

export const EMPTY_RESULT: PaymentsResult = {
  total_collected: 0,
  count: 0,
  voided_count: 0,
  voided_total: 0,
  breakdown: {},
  collectors: [],
  transactions: [],
}

export const MONTHS_PER_PERIOD: Partial<Record<Period, number>> = {
  month: 1,
  quarter: 3,
  semester: 6,
  year: 12,
}

export const METHOD_ACCENTS: Record<
  string,
  { accent: string; icon: React.ComponentType<{ className?: string }> }
> = {
  cash: { accent: 'text-emerald-400', icon: Wallet },
  transfer: { accent: 'text-brand-300', icon: Landmark },
  card: { accent: 'text-purple-400', icon: CreditCard },
  deposit: { accent: 'text-cyan-400', icon: ArrowUpRight },
}

export function toISODate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function shiftRef(period: Period, ref: Date, dir: -1 | 1): Date {
  if (period === 'day') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + dir)
  if (period === 'week') return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 7 * dir)
  const months = MONTHS_PER_PERIOD[period] ?? 0
  return new Date(ref.getFullYear(), ref.getMonth() + months * dir, 1)
}

export function extractFilename(header: string | undefined, fallback: string): string {
  if (!header) return fallback
  const match = header.match(/filename="?([^";]+)"?/i)
  return match?.[1] ?? fallback
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}
