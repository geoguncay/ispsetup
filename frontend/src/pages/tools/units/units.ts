/** Conversiones de potencia, velocidad, tiempo de descarga y consumo. */

export const dbmToMw = (dbm: number) => 10 ** (dbm / 10)
export const mwToDbm = (mw: number) => (mw > 0 ? 10 * Math.log10(mw) : -Infinity)
/** dB → relación de potencia (10 dB = ×10). */
export const dbToRatio = (db: number) => 10 ** (db / 10)
export const ratioToDb = (ratio: number) => (ratio > 0 ? 10 * Math.log10(ratio) : -Infinity)
/** Porcentaje de potencia que queda tras una pérdida en dB. */
export const lossToPercent = (db: number) => 100 / dbToRatio(db)

export type RateUnit = 'kbps' | 'Mbps' | 'Gbps' | 'KB/s' | 'MB/s'

/** Factor a kbps (decimal, como RouterOS y los planes: 1 Mbps = 1000 kbps; 1 byte = 8 bits). */
export const RATE_TO_KBPS: Record<RateUnit, number> = {
  kbps: 1,
  Mbps: 1000,
  Gbps: 1_000_000,
  'KB/s': 8,
  'MB/s': 8000,
}

export const convertRate = (value: number, from: RateUnit, to: RateUnit) =>
  (value * RATE_TO_KBPS[from]) / RATE_TO_KBPS[to]

export type SizeUnit = 'MB' | 'GB' | 'TB'
export const SIZE_TO_MB: Record<SizeUnit, number> = { MB: 1, GB: 1000, TB: 1_000_000 }

/** Segundos para descargar un archivo a una velocidad, con una eficiencia (0–1) por protocolo. */
export function downloadSeconds(size: number, unit: SizeUnit, mbps: number, efficiency: number): number {
  const megabits = size * SIZE_TO_MB[unit] * 8
  const effective = mbps * Math.min(Math.max(efficiency, 0.01), 1)
  return effective > 0 ? megabits / effective : Infinity
}

/** GB al mes consumidos con un promedio de Mbps durante unas horas al día. */
export function monthlyGb(avgMbps: number, hoursPerDay: number, days = 30): number {
  return (avgMbps * 3600 * hoursPerDay * days) / 8 / 1000
}

/** Promedio de Mbps que equivale a un consumo mensual en GB (24 h al día). */
export function gbToAvgMbps(gb: number, days = 30): number {
  return (gb * 1000 * 8) / (days * 24 * 3600)
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—'
  if (seconds < 1) return `${(seconds * 1000).toFixed(0)} ms`
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.round(seconds % 60)
  if (h > 0) return `${h} h ${m} min`
  return `${m} min ${s} s`
}

/** Número legible sin ceros de más. */
export function fmt(value: number, digits = 3): string {
  if (!Number.isFinite(value)) return '—'
  if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2)
  return (+value.toFixed(digits)).toLocaleString('es', { maximumFractionDigits: digits })
}
