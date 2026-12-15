/**
 * Agrupación espacial por torre/proximidad en pantalla (EPSG:3857) y cálculo de
 * despliegue en abanico (spiderfy) para equipos de infraestructura cercanos o colocalizados.
 */
import type { NodeType } from '../types'

const TILE_SIZE = 256

export type InfraNodeType = Exclude<NodeType, 'client'>

export interface InfraDeviceItem {
  key: string
  nodeType: InfraNodeType
  id: string
  name: string
  sub: string | null
  kindLabel: string
  status: string
  siteName: string | null
  isPtp: boolean
  pos: [number, number]
}

export interface InfraCluster {
  id: string
  center: [number, number]
  label: string
  items: InfraDeviceItem[]
  worstStatus: 'offline' | 'degraded' | 'online' | 'unknown'
  offlineCount: number
  typeColors: string[]
}

export interface InfraGroupingResult {
  standaloneKeys: Set<string>
  clusters: InfraCluster[]
  clusterById: Map<string, InfraCluster>
}

const TYPE_ORDER: Record<InfraNodeType, number> = {
  load_balancer: 0,
  router: 1,
  ap: 2,
}

const TYPE_COLOR: Record<string, string> = {
  load_balancer: '#8b5cf6',
  router: '#3b82f6',
  ap: '#f97316',
  ptp: '#14b8a6',
}

/** Proyección EPSG:3857 (idéntica a Leaflet) de [lat, lng] a píxeles del mundo en `zoom`. */
export function latLngToWorldPixel(lat: number, lng: number, zoom: number): [number, number] {
  const scale = TILE_SIZE * Math.pow(2, zoom)
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat))
  const sinLat = Math.sin((clampedLat * Math.PI) / 180)
  const x = ((lng + 180) / 360) * scale
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale
  return [x, y]
}

/** Proyección inversa EPSG:3857 de píxeles del mundo en `zoom` a [lat, lng]. */
export function worldPixelToLatLng(x: number, y: number, zoom: number): [number, number] {
  const scale = TILE_SIZE * Math.pow(2, zoom)
  const lng = (x / scale) * 360 - 180
  const n = Math.PI - (2 * Math.PI * y) / scale
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  return [lat, lng]
}

function classifyWorstStatus(items: InfraDeviceItem[]): InfraCluster['worstStatus'] {
  let hasDegraded = false
  let hasOnline = false
  for (const item of items) {
    if (item.status === 'offline' || item.status === 'no_internet') return 'offline'
    if (item.status === 'degraded' || item.status === 'tunnel_down') hasDegraded = true
    else if (item.status === 'online') hasOnline = true
  }
  if (hasDegraded) return 'degraded'
  if (hasOnline) return 'online'
  return 'unknown'
}

function pickClusterLabel(items: InfraDeviceItem[]): string {
  const counts = new Map<string, number>()
  for (const it of items) {
    if (it.siteName) counts.set(it.siteName, (counts.get(it.siteName) ?? 0) + 1)
  }
  let topSite: string | null = null
  let topCount = 0
  for (const [name, count] of counts.entries()) {
    if (count > topCount) {
      topSite = name
      topCount = count
    }
  }
  if (topSite && topCount >= Math.ceil(items.length / 2)) {
    return `Torre ${topSite}`
  }
  return `${items.length} equipos cercanos`
}

/**
 * Agrupa equipos de infraestructura cuya separación en pantalla al `zoom` actual
 * sea menor o igual a `thresholdPx`. Los equipos en `pinnedKeys` siempre permanecen
 * fuera de cualquier grupo (seleccionados, en movimiento, extremos PtP activos o en arrastre).
 */
export function groupNearbyInfra(
  items: InfraDeviceItem[],
  zoom: number,
  pinnedKeys: Set<string>,
  thresholdPx = 38,
): InfraGroupingResult {
  const standaloneKeys = new Set<string>()
  const unpinned: { item: InfraDeviceItem; px: [number, number] }[] = []

  const sorted = [...items].sort((a, b) => a.key.localeCompare(b.key))
  for (const item of sorted) {
    if (pinnedKeys.has(item.key)) {
      standaloneKeys.add(item.key)
    } else {
      unpinned.push({ item, px: latLngToWorldPixel(item.pos[0], item.pos[1], zoom) })
    }
  }

  const rawGroups: { anchorPx: [number, number]; members: InfraDeviceItem[] }[] = []

  for (const entry of unpinned) {
    let bestGroup: (typeof rawGroups)[number] | null = null
    let bestDist = Infinity

    for (const g of rawGroups) {
      const dist = Math.hypot(entry.px[0] - g.anchorPx[0], entry.px[1] - g.anchorPx[1])
      if (dist <= thresholdPx && dist < bestDist) {
        bestDist = dist
        bestGroup = g
      }
    }

    if (bestGroup) {
      bestGroup.members.push(entry.item)
    } else {
      rawGroups.push({ anchorPx: entry.px, members: [entry.item] })
    }
  }

  const clusters: InfraCluster[] = []
  const clusterById = new Map<string, InfraCluster>()

  for (const g of rawGroups) {
    if (g.members.length === 1) {
      standaloneKeys.add(g.members[0].key)
      continue
    }

    const ordered = [...g.members].sort((a, b) => {
      const tDiff = TYPE_ORDER[a.nodeType] - TYPE_ORDER[b.nodeType]
      if (tDiff !== 0) return tDiff
      if (a.isPtp !== b.isPtp) return a.isPtp ? 1 : -1
      return a.name.localeCompare(b.name)
    })

    const avgLat = ordered.reduce((acc, it) => acc + it.pos[0], 0) / ordered.length
    const avgLng = ordered.reduce((acc, it) => acc + it.pos[1], 0) / ordered.length
    const id = `tower:${ordered.map((it) => it.key).join('|')}`
    const offlineCount = ordered.filter((it) => it.status === 'offline' || it.status === 'no_internet').length

    const colorSet = new Set<string>()
    for (const it of ordered) {
      const colorKey = it.nodeType === 'ap' && it.isPtp ? 'ptp' : it.nodeType
      colorSet.add(TYPE_COLOR[colorKey] ?? '#94a3b8')
    }

    const cluster: InfraCluster = {
      id,
      center: [avgLat, avgLng],
      label: pickClusterLabel(ordered),
      items: ordered,
      worstStatus: classifyWorstStatus(ordered),
      offlineCount,
      typeColors: Array.from(colorSet),
    }

    clusters.push(cluster)
    clusterById.set(id, cluster)
  }

  return { standaloneKeys, clusters, clusterById }
}

/**
 * Calcula posiciones visuales en abanico (círculo o espiral si hay >8 equipos)
 * en espacio de píxeles al `zoom` actual para que los íconos nunca se solapen al abrir una torre.
 */
export function computeSpiderfyPositions(
  cluster: InfraCluster,
  zoom: number,
): Map<string, [number, number]> {
  const result = new Map<string, [number, number]>()
  const [cx, cy] = latLngToWorldPixel(cluster.center[0], cluster.center[1], zoom)
  const count = cluster.items.length

  if (count <= 8) {
    const radiusPx = Math.max(48, Math.min(82, 34 + count * 6))
    for (let i = 0; i < count; i++) {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / count
      const px = cx + Math.cos(angle) * radiusPx
      const py = cy + Math.sin(angle) * radiusPx
      result.set(cluster.items[i].key, worldPixelToLatLng(px, py, zoom))
    }
    return result
  }

  // Dos anillos concéntricos si una torre tiene más de 8 equipos
  const innerCount = Math.min(6, Math.floor(count / 2))
  const outerCount = count - innerCount
  const innerRadius = 54
  const outerRadius = 104

  for (let i = 0; i < innerCount; i++) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / innerCount
    result.set(
      cluster.items[i].key,
      worldPixelToLatLng(cx + Math.cos(angle) * innerRadius, cy + Math.sin(angle) * innerRadius, zoom),
    )
  }
  for (let j = 0; j < outerCount; j++) {
    const angle = -Math.PI / 2 + Math.PI / outerCount + (2 * Math.PI * j) / outerCount
    result.set(
      cluster.items[innerCount + j].key,
      worldPixelToLatLng(cx + Math.cos(angle) * outerRadius, cy + Math.sin(angle) * outerRadius, zoom),
    )
  }
  return result
}
