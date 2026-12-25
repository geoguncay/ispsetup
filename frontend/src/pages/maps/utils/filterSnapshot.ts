/**
 * Filtra un TopologySnapshot de forma uniforme para Mapa Geográfico y Lienzo de Topología.
 */
import {
  makeNodeKey,
  type MapFiltersState,
  type SnapshotAccessPoint,
  type SnapshotAlert,
  type SnapshotClient,
  type SnapshotLink,
  type SnapshotLoadBalancer,
  type SnapshotRouter,
  type TopologySnapshot,
} from '../types'

export interface FilteredTopology {
  loadBalancers: SnapshotLoadBalancer[]
  routers: SnapshotRouter[]
  accessPoints: SnapshotAccessPoint[]
  clients: SnapshotClient[]
  links: SnapshotLink[]
  alerts: SnapshotAlert[]
  ptpApIds: Set<string>
  /** Pareja PtP de cada AP (ap↔ap), independiente de si la capa de enlaces está visible. */
  ptpPeerByApId: Map<string, string>
}

export function filterSnapshot(
  snapshot: TopologySnapshot | undefined,
  filters: MapFiltersState,
  includedNodes: string[] | null = null,
): FilteredTopology {
  if (!snapshot) {
    return {
      loadBalancers: [],
      routers: [],
      accessPoints: [],
      clients: [],
      links: [],
      alerts: [],
      ptpApIds: new Set(),
      ptpPeerByApId: new Map(),
    }
  }

  const includedSet = includedNodes && includedNodes.length > 0 ? new Set(includedNodes) : null
  const hiddenSet = filters.hiddenNodes && filters.hiddenNodes.length > 0 ? new Set(filters.hiddenNodes) : null
  const isIncluded = (type: 'load_balancer' | 'router' | 'ap' | 'client', id: string) => {
    const key = makeNodeKey(type, id)
    if (hiddenSet?.has(key)) return false
    return !includedSet || includedSet.has(key)
  }

  // Detectar qué APs pertenecen a enlaces PtP
  const ptpApIds = new Set<string>()
  for (const ap of snapshot.access_points) {
    if (ap.link_mode === 'ptp' || ap.role === 'station') ptpApIds.add(ap.id)
  }
  // Pareja de cada extremo PtP: se calcula sobre todos los enlaces para que la orientación no dependa de la capa visible
  const ptpPeerByApId = new Map<string, string>()
  for (const l of snapshot.links) {
    if (l.kind === 'ptp') {
      if (l.source_type === 'ap') ptpApIds.add(l.source_id)
      if (l.target_type === 'ap') ptpApIds.add(l.target_id)
      if (l.source_type === 'ap' && l.target_type === 'ap') {
        ptpPeerByApId.set(l.source_id, l.target_id)
        ptpPeerByApId.set(l.target_id, l.source_id)
      }
    }
  }

  // 1. Routers filtrados por sitio / routerId / vista curada
  let routers = snapshot.routers.filter((r) => {
    if (!isIncluded('router', r.id)) return false
    if (filters.routerId && r.id !== filters.routerId) return false
    if (filters.siteId && r.site_id !== filters.siteId) return false
    return true
  })
  const matchedRouterIds = new Set(routers.map((r) => r.id))

  // 2. Balanceadores filtrados (si se filtra por router, conservar su uplink LB o LB en la misma torre/sitio)
  const matchedRouterSiteIds = new Set(
    routers.map((r) => r.site_id).filter((sid): sid is string => Boolean(sid)),
  )
  const upstreamLbIds = new Set(
    routers.filter((r) => r.uplink_type === 'load_balancer' && r.uplink_id).map((r) => r.uplink_id!),
  )
  for (const l of snapshot.links) {
    if (l.source_type === 'load_balancer' && l.target_type === 'router' && matchedRouterIds.has(l.target_id)) {
      upstreamLbIds.add(l.source_id)
    } else if (l.target_type === 'load_balancer' && l.source_type === 'router' && matchedRouterIds.has(l.source_id)) {
      upstreamLbIds.add(l.target_id)
    }
  }
  let loadBalancers = snapshot.load_balancers.filter((lb) => {
    if (!isIncluded('load_balancer', lb.id)) return false
    if (filters.routerId) {
      return upstreamLbIds.has(lb.id) || Boolean(lb.site_id && matchedRouterSiteIds.has(lb.site_id))
    }
    if (filters.siteId && lb.site_id !== filters.siteId && !upstreamLbIds.has(lb.id)) return false
    return true
  })

  // 3. APs filtrados: si se filtra por router, seguir cadena de enlaces desde ese router
  const apConnectedToRouter = new Set<string>()
  if (filters.routerId) {
    for (const ap of snapshot.access_points) {
      if (ap.router_id === filters.routerId) apConnectedToRouter.add(ap.id)
    }
    for (const l of snapshot.links) {
      if (l.source_type === 'router' && l.source_id === filters.routerId && l.target_type === 'ap') {
        apConnectedToRouter.add(l.target_id)
      }
      if (l.target_type === 'router' && l.target_id === filters.routerId && l.source_type === 'ap') {
        apConnectedToRouter.add(l.source_id)
      }
    }
    // Expandir saltos PtP / AP→AP
    let grew = true
    while (grew) {
      grew = false
      for (const l of snapshot.links) {
        if (l.source_type === 'ap' && l.target_type === 'ap') {
          if (apConnectedToRouter.has(l.source_id) && !apConnectedToRouter.has(l.target_id)) {
            apConnectedToRouter.add(l.target_id)
            grew = true
          } else if (apConnectedToRouter.has(l.target_id) && !apConnectedToRouter.has(l.source_id)) {
            apConnectedToRouter.add(l.source_id)
            grew = true
          }
        }
      }
    }
  }

  const accessPoints = snapshot.access_points.filter((ap) => {
    if (!isIncluded('ap', ap.id)) return false
    if (filters.medium === 'fiber') return false
    if (filters.routerId && !apConnectedToRouter.has(ap.id)) return false
    if (filters.siteId && ap.site_id !== filters.siteId && !(ap.router_id && matchedRouterIds.has(ap.router_id))) {
      return false
    }
    const isPtp = ptpApIds.has(ap.id)
    if (isPtp && !filters.layers.ptp) return false
    if (!isPtp && !filters.layers.aps) return false
    return true
  })

  // 4. Clientes filtrados
  let clients = snapshot.clients.filter((c) => {
    if (!isIncluded('client', c.id)) return false
    if (filters.medium === 'radio' && c.medium === 'fiber') return false
    if (filters.medium === 'fiber' && c.medium !== 'fiber') return false
    if (filters.routerId && c.router_id !== filters.routerId) return false
    if (filters.siteId && c.site_id !== filters.siteId && !(c.router_id && matchedRouterIds.has(c.router_id))) {
      return false
    }
    return true
  })

  // Aplicar capas de visibilidad
  if (!filters.layers.load_balancers) loadBalancers = []
  if (!filters.layers.routers) routers = []
  if (!filters.layers.clients) clients = []

  const visibleNodeKeys = new Set<string>([
    ...loadBalancers.map((lb) => makeNodeKey('load_balancer', lb.id)),
    ...routers.map((r) => makeNodeKey('router', r.id)),
    ...accessPoints.map((a) => makeNodeKey('ap', a.id)),
    ...clients.map((c) => makeNodeKey('client', c.id)),
  ])

  const links = filters.layers.links
    ? snapshot.links.filter(
        (l) =>
          visibleNodeKeys.has(makeNodeKey(l.source_type, l.source_id)) &&
          visibleNodeKeys.has(makeNodeKey(l.target_type, l.target_id)),
      )
    : []

  const alerts = snapshot.alerts.filter((a) => visibleNodeKeys.has(a.node_key))

  return {
    loadBalancers,
    routers,
    accessPoints,
    clients,
    links,
    alerts,
    ptpApIds,
    ptpPeerByApId,
  }
}
