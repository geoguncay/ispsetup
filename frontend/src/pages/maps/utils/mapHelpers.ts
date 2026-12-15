/**
 * Utilidades compartidas del workspace NOC de mapas y topología.
 */
import {
  makeNodeKey,
  type MapFiltersState,
  type NodeType,
  type TopologySnapshot,
} from '../types'
import type { FilteredTopology } from './filterSnapshot'

export type DeviceLayerKey = Exclude<keyof MapFiltersState['layers'], 'links'>

export interface LayerDeviceEntry {
  key: string
  name: string
  status?: string | null
  sub?: string | null
}

/** Extrae el mensaje `detail` de un error de Axios o devuelve un mensaje de respaldo. */
export function extractApiError(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'response' in err) {
    const resp = (err as { response?: { data?: { detail?: unknown } } }).response
    if (typeof resp?.data?.detail === 'string' && resp.data.detail.trim()) {
      return resp.data.detail
    }
  }
  return fallback
}

/** Combina un estado base de filtros con un parche parcial (ej. al abrir una vista guardada). */
export function mergeFilters(
  base: MapFiltersState,
  incoming?: Partial<MapFiltersState> | null,
): MapFiltersState {
  if (!incoming) return base
  return {
    siteId: incoming.siteId ?? base.siteId,
    routerId: incoming.routerId ?? base.routerId,
    medium: incoming.medium ?? base.medium,
    layers: {
      ...base.layers,
      ...(incoming.layers ?? {}),
    },
    showSectors: incoming.showSectors ?? base.showSectors,
    sectorOpacity: incoming.sectorOpacity ?? base.sectorOpacity,
    sectorInvertPalette: incoming.sectorInvertPalette ?? base.sectorInvertPalette,
    showTraffic: incoming.showTraffic ?? base.showTraffic,
    layoutDirection: incoming.layoutDirection ?? base.layoutDirection,
    hiddenNodes: Array.isArray(incoming.hiddenNodes) ? incoming.hiddenNodes : base.hiddenNodes,
  }
}

/** Verifica si un nodo específico tiene coordenadas efectivas en el snapshot actual. */
export function nodeHasCoordinates(
  snapshot: TopologySnapshot | undefined,
  nodeType: NodeType,
  id: string,
): boolean {
  if (!snapshot) return false
  if (nodeType === 'load_balancer') {
    const d = snapshot.load_balancers.find((x) => x.id === id)
    return d?.latitude != null && d?.longitude != null
  }
  if (nodeType === 'router') {
    const d = snapshot.routers.find((x) => x.id === id)
    return d?.latitude != null && d?.longitude != null
  }
  if (nodeType === 'ap') {
    const d = snapshot.access_points.find((x) => x.id === id)
    return d?.latitude != null && d?.longitude != null
  }
  const d = snapshot.clients.find((x) => x.id === id)
  return d?.latitude != null && d?.longitude != null
}

/** Agrupa los dispositivos del alcance activo por capa para el panel de Capas visibles. */
export function buildLayerDevices(scoped: FilteredTopology): Record<DeviceLayerKey, LayerDeviceEntry[]> {
  const aps: LayerDeviceEntry[] = []
  const ptp: LayerDeviceEntry[] = []

  for (const a of scoped.accessPoints) {
    const entry: LayerDeviceEntry = {
      key: makeNodeKey('ap', a.id),
      name: a.name,
      status: a.status,
      sub: a.ip ?? a.site_name,
    }
    if (scoped.ptpApIds.has(a.id)) ptp.push(entry)
    else aps.push(entry)
  }

  return {
    load_balancers: scoped.loadBalancers.map((lb) => ({
      key: makeNodeKey('load_balancer', lb.id),
      name: lb.name,
      status: lb.status,
      sub: lb.lan_ip || lb.ip,
    })),
    routers: scoped.routers.map((r) => ({
      key: makeNodeKey('router', r.id),
      name: r.name,
      status: r.status,
      sub: r.lan_ip || r.ip,
    })),
    aps,
    ptp,
    clients: scoped.clients.map((c) => ({
      key: makeNodeKey('client', c.id),
      name: c.full_name,
      status: !c.active
        ? 'degraded'
        : c.connection_online === false
          ? 'offline'
          : c.connection_online === true
            ? 'online'
            : 'unknown',
      sub: c.ip ?? c.cedula,
    })),
  }
}
