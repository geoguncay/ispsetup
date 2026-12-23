/**
 * Estado de clientes y enlaces para la exportación KML.
 */
import { type SnapshotClient, type SnapshotLink } from '../../types'
import type { TerrainLosScope } from './kmzTypes'

export function clientStatusKey(c: SnapshotClient): 'online' | 'offline' | 'suspended' | 'unknown' {
  if (!c.active) return 'suspended'
  if (c.connection_online === true) return 'online'
  if (c.connection_online === false) return 'offline'
  return 'unknown'
}

export function clientStatusColor(key: ReturnType<typeof clientStatusKey>): string {
  switch (key) {
    case 'online':
      return '#10b981'
    case 'offline':
      return '#ef4444'
    case 'suspended':
      return '#f59e0b'
    default:
      return '#64748b'
  }
}

export function clientStatusText(key: ReturnType<typeof clientStatusKey>): string {
  switch (key) {
    case 'online':
      return 'En línea'
    case 'offline':
      return 'Fuera de línea'
    case 'suspended':
      return 'Suspendido'
    default:
      return 'Sin dato'
  }
}

export function normalizeStatusKey(status?: string | null): 'online' | 'degraded' | 'offline' | 'unknown' {
  switch (status) {
    case 'online':
      return 'online'
    case 'degraded':
    case 'tunnel_down':
      return 'degraded'
    case 'offline':
    case 'no_internet':
      return 'offline'
    default:
      return 'unknown'
  }
}

export function isLinkEligibleForRfAnalysis(link: SnapshotLink, scope: TerrainLosScope): boolean {
  if (link.kind === 'ptp') return true
  if (scope === 'all_rf' && link.kind === 'ap') return true
  return false
}
