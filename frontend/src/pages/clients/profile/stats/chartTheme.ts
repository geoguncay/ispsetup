/**
 * Tema de las gráficas de la pestaña Estadísticas: colores validados, ejes, tooltip y formatos.
 *
 * Colores de serie validados sobre la superficie oscura (#0b1121) con el validador de la skill dataviz:
 * banda de luminosidad, croma, separación para daltonismo (ΔE 14,8) y contraste ≥ 3:1.
 */

export const SERIES = {
  primary: '#0aa5c0',   // descarga, latencia, señal
  secondary: '#8b5cf6', // subida, jitter, ruido
} as const

/** Estados (reservados: nunca se usan como color de serie; siempre van con etiqueta). */
export const STATUS = {
  good: '#0aac23',
  warning: '#fbb315',
  critical: '#dc3c3d',
  unknown: '#383838',
  suspended: '#64748b',
} as const

export const GRID = 'rgba(255,255,255,0.06)'
export const AXIS = {
  tick: { fontSize: 10, fill: 'rgba(255,255,255,0.45)' },
  stroke: 'rgba(255,255,255,0.1)',
  tickLine: false,
} as const

export const TOOLTIP_STYLE = {
  contentStyle: {
    background: 'rgba(15,15,25,0.94)',
    border: '1px solid rgba(255,255,255,0.1)',
    borderRadius: 12,
    fontSize: 12,
  },
  labelStyle: { color: 'rgba(255,255,255,0.7)', marginBottom: 4 },
  itemStyle: { color: 'rgba(255,255,255,0.9)', padding: 0 },
  cursor: { stroke: 'rgba(255,255,255,0.25)', strokeWidth: 1 },
} as const

export const fmtPct = (v: number | null | undefined, digits = 1) =>
  v == null ? '—' : `${v.toFixed(digits).replace('.', ',')} %`
export const fmtMs = (v: number | null | undefined) =>
  v == null ? '—' : `${v < 10 ? v.toFixed(1).replace('.', ',') : Math.round(v)} ms`
export const fmtMoney = (v: number) => `$${v.toFixed(2)}`

export function formatRate(bps: number | null | undefined): string {
  if (!bps) return '—'
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps']
  const unit = Math.min(Math.floor(Math.log(bps) / Math.log(1000)), units.length - 1)
  return `${(bps / Math.pow(1000, unit)).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

/** Diferencia con el periodo anterior como texto ("+0,4 pts", "−3 ms"). */
export function delta(curr: number | null, prev: number | null, unit: string, digits = 1): string | null {
  if (curr == null || prev == null) return null
  const d = curr - prev
  if (Math.abs(d) < Math.pow(10, -digits)) return 'igual que el periodo anterior'
  return `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(digits).replace('.', ',')}${unit} vs. periodo anterior`
}
