/**
 * Cálculo del simulador de facturación de un cliente: periodos, prorrateo y vencimientos.
 * Función pura: el hook de cliente le pasa los valores del formulario y de los catálogos.
 */
import type { ClientFormData } from './schema'

export interface ClientSimulationInput {
  billingStart: ClientFormData['billing_start']
  billingPeriodStartDay: ClientFormData['billing_period_start_day']
  billingType: ClientFormData['billing_type']
  invoiceAdvanceDays: ClientFormData['invoice_advance_days']
  separateProration: ClientFormData['separate_proration']
  planPrice: number
  planName: string
  recurringServicesPrice: number
  oneTimeServicesPrice: number
  dueDateMode: string | undefined
  graceDays: number | undefined
}

export function buildClientSimulation(input: ClientSimulationInput) {
  const startStr = input.billingStart || new Date().toISOString().split('T')[0]
  const startDay = Number(input.billingPeriodStartDay) || 1
  const billingType = input.billingType || 'forward'
  const advanceDays = Number(input.invoiceAdvanceDays) || 0
  const separateProration = !!input.separateProration

  const planPrice = Number(input.planPrice) || 0
  const planName = input.planName

  const formatDate = (date: Date) => {
    const day = String(date.getDate()).padStart(2, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const year = date.getFullYear()
    return `${day}/${month}/${year}`
  }

  const addDays = (date: Date, days: number) => {
    const d = new Date(date.getTime())
    d.setDate(d.getDate() + days)
    return d
  }

  // Replica la regla de vencimiento configurada en Ajustes → Facturación (backend: billing.py _resolve_due_date)
  const resolveDueDate = (creationDate: Date) => {
    const mode = input.dueDateMode || 'fixed_term'
    if (mode === 'cutoff_date') {
      const lastDayOfMonth = new Date(creationDate.getFullYear(), creationDate.getMonth() + 1, 0).getDate()
      const day = Math.min(startDay, lastDayOfMonth)
      let dueDate = new Date(creationDate.getFullYear(), creationDate.getMonth(), day)
      if (dueDate.getTime() < new Date(creationDate.getFullYear(), creationDate.getMonth(), creationDate.getDate()).getTime()) {
        const nextMonth = creationDate.getMonth() + 1
        const nextYear = creationDate.getFullYear() + (nextMonth > 11 ? 1 : 0)
        const nextMNormalized = nextMonth > 11 ? 0 : nextMonth
        const lastDayNext = new Date(nextYear, nextMNormalized + 1, 0).getDate()
        dueDate = new Date(nextYear, nextMNormalized, Math.min(startDay, lastDayNext))
      }
      return dueDate
    }
    const graceDays = input.graceDays ?? 10
    return addDays(creationDate, graceDays)
  }

  const parts = startStr.split('-')
  const startY = Number(parts[0])
  const startM = Number(parts[1]) - 1
  const startD = Number(parts[2])

  const D_start = new Date(startY, startM, startD)

  let periodStart = new Date(startY, startM, Math.min(startDay, new Date(startY, startM + 1, 0).getDate()))
  if (D_start < periodStart) {
    const prevM = startM - 1
    const prevY = prevM < 0 ? startY - 1 : startY
    const prevMNormalized = prevM < 0 ? 11 : prevM
    periodStart = new Date(prevY, prevMNormalized, Math.min(startDay, new Date(prevY, prevMNormalized + 1, 0).getDate()))
  }

  const nextM = periodStart.getMonth() + 1
  const nextY = periodStart.getFullYear() + (nextM > 11 ? 1 : 0)
  const nextMNormalized = nextM > 11 ? 0 : nextM
  const periodNextStart = new Date(nextY, nextMNormalized, Math.min(startDay, new Date(nextY, nextMNormalized + 1, 0).getDate()))

  const periodEnd = new Date(periodNextStart.getTime() - 24 * 60 * 60 * 1000)

  const normalDays = Math.round((periodEnd.getTime() - periodStart.getTime()) / (24 * 60 * 60 * 1000)) + 1
  const proratedDays = Math.round((periodEnd.getTime() - D_start.getTime()) / (24 * 60 * 60 * 1000)) + 1

  const ratio = Math.max(0, Math.min(1, proratedDays / normalDays))
  const proratedPlanPrice = planPrice * ratio
  const proratedRecurringServicesPrice = input.recurringServicesPrice * ratio

  let firstInvoice: {
    periodoDesde: string
    periodoHasta: string
    nombrePlan: string
    monto: number
    fechaCreacion: string
    fechaVencimiento: string
  }

  let nextInvoice: {
    periodoDesde: string
    periodoHasta: string
    nombrePlan: string
    monto: number
    fechaCreacion: string
    fechaVencimiento: string
  }

  const isProrated = D_start.getTime() > periodStart.getTime() && ratio < 1.0

  if (isProrated) {
    if (separateProration) {
      const firstMonto = proratedPlanPrice + proratedRecurringServicesPrice + input.oneTimeServicesPrice

      let creationDate: Date
      if (billingType === 'forward') {
        creationDate = D_start
      } else {
        creationDate = periodNextStart
      }
      const finalCreationDate = addDays(creationDate, -advanceDays)
      const dueDate = resolveDueDate(finalCreationDate)

      firstInvoice = {
        periodoDesde: formatDate(D_start),
        periodoHasta: formatDate(periodEnd),
        nombrePlan: planName,
        monto: Number(firstMonto.toFixed(2)),
        fechaCreacion: formatDate(finalCreationDate),
        fechaVencimiento: formatDate(dueDate),
      }

      const nextMonto = planPrice + input.recurringServicesPrice

      let nextCreationDate: Date
      if (billingType === 'forward') {
        nextCreationDate = periodNextStart
      } else {
        const nextNextM = periodNextStart.getMonth() + 1
        const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
        const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
        nextCreationDate = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
      }
      const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
      const nextDueDate = resolveDueDate(finalNextCreationDate)

      const nextNextM = periodNextStart.getMonth() + 1
      const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
      const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
      const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
      const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

      nextInvoice = {
        periodoDesde: formatDate(periodNextStart),
        periodoHasta: formatDate(nextPeriodEnd),
        nombrePlan: planName,
        monto: Number(nextMonto.toFixed(2)),
        fechaCreacion: formatDate(finalNextCreationDate),
        fechaVencimiento: formatDate(nextDueDate),
      }
    } else {
      const nextNextM = periodNextStart.getMonth() + 1
      const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
      const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
      const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
      const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

      const firstMonto = proratedPlanPrice + proratedRecurringServicesPrice + planPrice + input.recurringServicesPrice + input.oneTimeServicesPrice

      let creationDate: Date
      if (billingType === 'forward') {
        creationDate = D_start
      } else {
        creationDate = periodNextNextStart
      }
      const finalCreationDate = addDays(creationDate, -advanceDays)
      const dueDate = resolveDueDate(finalCreationDate)

      firstInvoice = {
        periodoDesde: formatDate(D_start),
        periodoHasta: formatDate(nextPeriodEnd),
        nombrePlan: planName,
        monto: Number(firstMonto.toFixed(2)),
        fechaCreacion: formatDate(finalCreationDate),
        fechaVencimiento: formatDate(dueDate),
      }

      const nextMonto = planPrice + input.recurringServicesPrice

      let nextCreationDate: Date
      if (billingType === 'forward') {
        nextCreationDate = periodNextNextStart
      } else {
        const n3M = periodNextNextStart.getMonth() + 1
        const n3Y = periodNextNextStart.getFullYear() + (n3M > 11 ? 1 : 0)
        const n3MNormalized = n3M > 11 ? 0 : n3M
        nextCreationDate = new Date(n3Y, n3MNormalized, Math.min(startDay, new Date(n3Y, n3MNormalized + 1, 0).getDate()))
      }
      const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
      const nextDueDate = resolveDueDate(finalNextCreationDate)

      const n3M = periodNextNextStart.getMonth() + 1
      const n3Y = periodNextNextStart.getFullYear() + (n3M > 11 ? 1 : 0)
      const n3MNormalized = n3M > 11 ? 0 : n3M
      const periodN3Start = new Date(n3Y, n3MNormalized, Math.min(startDay, new Date(n3Y, n3MNormalized + 1, 0).getDate()))
      const nextNextPeriodEnd = new Date(periodN3Start.getTime() - 24 * 60 * 60 * 1000)

      nextInvoice = {
        periodoDesde: formatDate(periodNextNextStart),
        periodoHasta: formatDate(nextNextPeriodEnd),
        nombrePlan: planName,
        monto: Number(nextMonto.toFixed(2)),
        fechaCreacion: formatDate(finalNextCreationDate),
        fechaVencimiento: formatDate(nextDueDate),
      }
    }
  } else {
    const firstMonto = planPrice + input.recurringServicesPrice + input.oneTimeServicesPrice

    let creationDate: Date
    if (billingType === 'forward') {
      creationDate = D_start
    } else {
      creationDate = periodNextStart
    }
    const finalCreationDate = addDays(creationDate, -advanceDays)
    const dueDate = resolveDueDate(finalCreationDate)

    firstInvoice = {
      periodoDesde: formatDate(D_start),
      periodoHasta: formatDate(periodEnd),
      nombrePlan: planName,
      monto: Number(firstMonto.toFixed(2)),
      fechaCreacion: formatDate(finalCreationDate),
      fechaVencimiento: formatDate(dueDate),
    }

    const nextMonto = planPrice + input.recurringServicesPrice
    let nextCreationDate: Date
    if (billingType === 'forward') {
      nextCreationDate = periodNextStart
    } else {
      const nextNextM = periodNextStart.getMonth() + 1
      const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
      const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
      nextCreationDate = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
    }
    const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
    const nextDueDate = resolveDueDate(finalNextCreationDate)

    const nextNextM = periodNextStart.getMonth() + 1
    const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
    const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
    const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
    const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

    nextInvoice = {
      periodoDesde: formatDate(periodNextStart),
      periodoHasta: formatDate(nextPeriodEnd),
      nombrePlan: planName,
      monto: Number(nextMonto.toFixed(2)),
      fechaCreacion: formatDate(finalNextCreationDate),
      fechaVencimiento: formatDate(nextDueDate),
    }
  }

  return {
    firstInvoice,
    nextInvoice,
  }
}
