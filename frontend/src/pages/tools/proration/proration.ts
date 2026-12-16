/**
 * Prorrateo de facturación. Réplica de backend/app/services/billing_cycle.py
 * (current_period_bounds, compute_plan_change_proration y prorated_first_invoice_amount) para
 * simular sin tocar datos. Las fechas se manejan en UTC a medianoche para contar días exactos.
 */

const DAY_MS = 86_400_000

const lastDayOf = (year: number, month0: number) => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate()
const utc = (year: number, month0: number, day: number) => new Date(Date.UTC(year, month0, day))

/** Fecha «AAAA-MM-DD» → Date UTC a medianoche. */
export function parseDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return null
  const d = utc(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

export const toIsoDate = (d: Date) => d.toISOString().slice(0, 10)

export const daysBetween = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / DAY_MS)

/** Límites [inicio, fin) del periodo mensual vigente en `now` para un día de corte. */
export function currentPeriodBounds(targetDay: number, now: Date): [Date, Date] {
  const y = now.getUTCFullYear()
  const mo = now.getUTCMonth()
  const boundary = utc(y, mo, Math.min(targetDay, lastDayOf(y, mo)))
  if (now >= boundary) {
    const ny = mo === 11 ? y + 1 : y
    const nm = (mo + 1) % 12
    return [boundary, utc(ny, nm, Math.min(targetDay, lastDayOf(ny, nm)))]
  }
  const py = mo === 0 ? y - 1 : y
  const pm = mo === 0 ? 11 : mo - 1
  return [utc(py, pm, Math.min(targetDay, lastDayOf(py, pm))), boundary]
}

const round2 = (n: number) => Math.round(n * 100) / 100

export interface PlanChangeResult {
  periodStart: Date
  periodEnd: Date
  daysInPeriod: number
  daysUsed: number
  daysRemaining: number
  priceDiff: number
  /** Positivo: cargo adicional (sube de plan). Negativo: crédito a favor del cliente. */
  amount: number
}

export function planChangeProration(oldPrice: number, newPrice: number, targetDay: number, on: Date): PlanChangeResult {
  const [periodStart, periodEnd] = currentPeriodBounds(targetDay, on)
  const daysInPeriod = Math.max(daysBetween(periodStart, periodEnd), 1)
  const daysUsed = Math.min(Math.max(daysBetween(periodStart, on), 0), daysInPeriod)
  const daysRemaining = daysInPeriod - daysUsed
  const priceDiff = newPrice - oldPrice
  return {
    periodStart, periodEnd, daysInPeriod, daysUsed, daysRemaining, priceDiff,
    amount: round2((priceDiff * daysRemaining) / daysInPeriod),
  }
}

export interface FirstInvoiceResult {
  periodStart: Date
  periodEnd: Date
  daysInPeriod: number
  daysRemaining: number
  prorated: boolean
  amount: number
}

/** Primera factura de un cliente que empieza a mitad de periodo. */
export function firstInvoiceProration(baseAmount: number, targetDay: number, start: Date): FirstInvoiceResult {
  const [periodStart, periodEnd] = currentPeriodBounds(targetDay, start)
  const daysInPeriod = Math.max(daysBetween(periodStart, periodEnd), 1)
  if (start.getTime() <= periodStart.getTime()) {
    return { periodStart, periodEnd, daysInPeriod, daysRemaining: daysInPeriod, prorated: false, amount: baseAmount }
  }
  const daysRemaining = Math.max(daysInPeriod - daysBetween(periodStart, start), 0)
  return { periodStart, periodEnd, daysInPeriod, daysRemaining, prorated: true, amount: round2((baseAmount * daysRemaining) / daysInPeriod) }
}
