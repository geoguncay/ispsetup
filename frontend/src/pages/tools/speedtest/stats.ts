/** Cálculos del test de velocidad (sin red): latencia, jitter y velocidad a partir de muestras. */

/** Bytes acumulados en el instante t (ms desde el inicio de la fase). */
export interface Sample {
  t: number
  bytes: number
}

export interface PingSummary {
  /** Mediana de los tiempos de ida y vuelta, en ms. */
  latency: number
  /** Promedio de la diferencia entre respuestas seguidas, en ms. */
  jitter: number
  min: number
  max: number
}

/** La primera respuesta abre la conexión (DNS, TCP, TLS): no cuenta. */
export function summarizePing(rtts: number[]): PingSummary | null {
  const xs = rtts.length > 1 ? rtts.slice(1) : rtts
  if (!xs.length) return null
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const latency = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  let diff = 0
  for (let i = 1; i < xs.length; i++) diff += Math.abs(xs[i] - xs[i - 1])
  return { latency, jitter: xs.length > 1 ? diff / (xs.length - 1) : 0, min: sorted[0], max: sorted[sorted.length - 1] }
}

export function mbpsBetween(a: Sample, b: Sample): number {
  const seconds = (b.t - a.t) / 1000
  return seconds > 0 ? ((b.bytes - a.bytes) * 8) / seconds / 1e6 : 0
}

/** Velocidad del último tramo (por defecto, el último segundo): lo que marca la aguja. */
export function liveMbps(samples: Sample[], windowMs = 1000): number {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  const first = samples.find((s) => s.t >= last.t - windowMs) ?? samples[0]
  return mbpsBetween(first === last ? samples[samples.length - 2] : first, last)
}

/**
 * Resultado de la fase: ignora el arranque (TCP aún acelerando) y promedia el resto.
 * El arranque es el 20 % de la fase, como máximo 2 s.
 */
export function finalMbps(samples: Sample[]): number {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  const grace = Math.min(2000, last.t * 0.2)
  const start = samples.find((s) => s.t >= grace) ?? samples[0]
  return mbpsBetween(start === last ? samples[0] : start, last)
}

/** Escala logarítmica del velocímetro: 0 → 0, `max` → 1. */
export function gaugeFraction(mbps: number, max = 1000): number {
  if (!(mbps > 0)) return 0
  return Math.min(1, Math.log10(1 + mbps) / Math.log10(1 + max))
}

export function formatMbps(v: number): string {
  if (!Number.isFinite(v)) return '—'
  if (v >= 1000) return `${+(v / 1000).toFixed(2)} Gbps`
  return `${v.toFixed(v < 10 ? 2 : 1)} Mbps`
}
