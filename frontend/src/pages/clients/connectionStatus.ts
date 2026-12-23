import type { components } from '@/types/api.generated'
/**
 * Estado de conexión de un cliente visto desde su router (worker `client_presence`, cada 60 s):
 * sesión PPPoE activa, tabla ARP, leases DHCP y ping desde el MikroTik.
 */

/** Estado de conexión: el tipo sale del schema del backend. */
export type ClientConnectionStatus = components['schemas']['ClientConnectionStatus']

export type ConnectionState = 'online' | 'offline' | 'unknown'

export function connectionState(status: ClientConnectionStatus | null | undefined): ConnectionState {
  if (!status || status.stale) return 'unknown'
  return status.online ? 'online' : 'offline'
}

export const CONNECTION_LABELS: Record<ConnectionState, string> = {
  online: 'En línea',
  offline: 'Fuera de línea',
  unknown: 'Sin datos',
}

export const SOURCE_LABELS: Record<NonNullable<ClientConnectionStatus['source']>, string> = {
  ppp: 'Sesión PPPoE activa',
  arp: 'Visto en la tabla ARP',
  ping: 'Responde al ping',
}

/** "hace 3 min", "hace 2 h", "hace 4 d". */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—'
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (seconds < 60) return 'hace un momento'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `hace ${hours} h`
  return `hace ${Math.round(hours / 24)} d`
}

export function formatLatency(status: ClientConnectionStatus | null | undefined): string {
  if (!status || status.packet_loss == null) return '—'
  if (status.packet_loss >= 100) return 'Sin respuesta'
  const latency = status.latency_ms != null ? `${status.latency_ms.toFixed(status.latency_ms < 10 ? 1 : 0)} ms` : '—'
  return status.packet_loss > 0 ? `${latency} · ${status.packet_loss}% pérdida` : latency
}

/** Jitter: < 10 ms bueno, hasta 30 ms aceptable, más afecta llamadas y juegos. */
export function jitterTone(ms: number | null | undefined): 'good' | 'warn' | 'bad' | 'none' {
  if (ms == null) return 'none'
  if (ms < 10) return 'good'
  if (ms <= 30) return 'warn'
  return 'bad'
}

export function formatJitter(ms: number | null | undefined): string {
  return ms == null ? '—' : `${ms.toFixed(ms < 10 ? 1 : 0)} ms`
}

/** Texto de ayuda breve (tooltip de la lista, pista del KPI). */
export function connectionHint(status: ClientConnectionStatus | null | undefined): string {
  const state = connectionState(status)
  if (!status) return 'Aún sin datos del router'
  if (state === 'unknown') return `Sin datos recientes del router (última lectura ${timeAgo(status.checked_at)})`
  if (state === 'online') {
    const parts = [
      status.source ? SOURCE_LABELS[status.source] : null,
      status.latency_ms != null ? formatLatency(status) : null,
      status.jitter_ms != null ? `jitter ${formatJitter(status.jitter_ms)}` : null,
    ]
    return parts.filter(Boolean).join(' · ')
  }
  return status.last_seen_at ? `Visto por última vez ${timeAgo(status.last_seen_at)}` : 'Nunca visto desde el router'
}
