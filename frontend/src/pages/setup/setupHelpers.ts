/**
 * Utilidades del asistente de configuración: fuerza de contraseña y resumen de facturación.
 */
import type { SetupForm } from './setupSchema'
export interface PasswordStrength {
  level: number
  label: string
  color: string
}

export function getPasswordStrength(password: string): PasswordStrength {
  if (!password) return { level: 0, label: '', color: '' }
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1
  if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1
  if (score <= 1) return { level: 1, label: 'Débil', color: 'bg-red-500' }
  if (score === 2) return { level: 2, label: 'Aceptable', color: 'bg-amber-500' }
  if (score === 3) return { level: 3, label: 'Buena', color: 'bg-sky-500' }
  return { level: 4, label: 'Fuerte', color: 'bg-emerald-500' }
}

export function describeBillingSummary(
  mode: SetupForm['billing_generation_mode'],
  day: number,
  graceDays: number,
  taxName: string,
  taxRate: number,
): string {
  const safeDay = Number.isFinite(day) ? day : 5
  const safeGrace = Number.isFinite(graceDays) ? graceDays : 10
  const safeRate = Number.isFinite(taxRate) ? taxRate : 0

  const when =
    mode === 'fixed_day'
      ? `el día ${safeDay} de cada mes`
      : mode === 'cutoff_date'
        ? 'el día de corte de cada cliente'
        : 'el día en que cada cliente inició su facturación'

  const due =
    safeGrace === 0
      ? 'el mismo día de emisión'
      : `${safeGrace} día${safeGrace === 1 ? '' : 's'} después`

  const taxText =
    safeRate > 0 ? ` con ${taxName || 'impuesto'} del ${safeRate}%` : ' sin impuesto global (0%)'

  return `Las facturas se emitirán ${when}, vencerán ${due}${taxText}.`
}
