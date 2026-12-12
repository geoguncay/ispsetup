/** Formato y umbrales de las lecturas SNMP de los equipos de clientes. */

export type SignalTone = 'good' | 'warn' | 'bad' | 'none'

/** Señal de un enlace de radio: > -65 dBm buena, hasta -75 aceptable, peor es mala. */
export function signalTone(dbm: number | null | undefined): SignalTone {
  if (dbm == null) return 'none'
  if (dbm >= -65) return 'good'
  if (dbm >= -75) return 'warn'
  return 'bad'
}

export const TONE_TEXT: Record<SignalTone, string> = {
  good: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-rose-400',
  none: 'text-muted-foreground',
}

export const VENDOR_LABELS: Record<string, string> = {
  ubiquiti: 'Ubiquiti airOS',
  mikrotik: 'MikroTik RouterOS',
  generic: 'Genérico',
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days) return `${days} d ${hours} h`
  if (hours) return `${hours} h ${minutes} min`
  return `${minutes} min`
}

export const dbm = (v: number | null | undefined) => (v == null ? '—' : `${v} dBm`)
export const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`)
export const mbps = (v: number | null | undefined) => (v == null ? '—' : `${v} Mbps`)
