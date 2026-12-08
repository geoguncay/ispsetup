/** Cálculos y validación de la ráfaga (burst) de un plan. Refleja la validación del backend. */

export interface BurstValues {
  burst_limit_down_kbps?: number | string | null
  burst_limit_up_kbps?: number | string | null
  burst_threshold_down_kbps?: number | string | null
  burst_threshold_up_kbps?: number | string | null
  burst_time_seconds?: number | string | null
}

export function burstDurationSeconds(thresholdKbps: number, timeSeconds: number, limitKbps: number): number {
  return limitKbps > 0 ? (thresholdKbps * timeSeconds) / limitKbps : 0
}

/** Errores de una configuración de ráfaga; vacío si no hay ráfaga o es válida. Refleja la validación del backend. */
export function burstErrors(values: BurstValues, speedDownKbps: number, speedUpKbps: number): string[] {
  const fields = [
    values.burst_limit_down_kbps, values.burst_limit_up_kbps,
    values.burst_threshold_down_kbps, values.burst_threshold_up_kbps, values.burst_time_seconds,
  ].map(num)
  if (fields.every((f) => f === 0)) return []
  if (fields.some((f) => f === 0)) {
    return ['La ráfaga necesita los cuatro datos: velocidad de ráfaga y umbral (descarga y subida) y tiempo.']
  }
  const errors: string[] = []
  if (fields[0] <= num(speedDownKbps) || fields[1] <= num(speedUpKbps)) {
    errors.push('La velocidad de ráfaga debe ser mayor que la velocidad del plan.')
  }
  if (fields[2] > num(speedDownKbps) || fields[3] > num(speedUpKbps)) {
    errors.push('El umbral no puede superar la velocidad del plan.')
  }
  return errors
}

export type BurstField =
  | 'burst_limit_down_kbps'
  | 'burst_limit_up_kbps'
  | 'burst_threshold_down_kbps'
  | 'burst_threshold_up_kbps'
  | 'burst_time_seconds'

export const num = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}
