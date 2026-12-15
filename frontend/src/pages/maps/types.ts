/**
 * Tipos y utilidades centrales del Workspace NOC de Mapas y Topología.
 */

export type NodeType = 'load_balancer' | 'router' | 'ap' | 'client'
export type LinkKind = 'ptp' | 'ap' | 'uplink' | 'fiber' | 'ethernet'
export type ApRole = 'ap' | 'station'
export type ViewMode = 'map' | 'topology' | 'split'
export type MapStyle = 'dark' | 'satellite' | 'streets' | 'topo'
export type CanvasTheme = 'dark' | 'light' | 'system'
export type MediumFilter = 'all' | 'radio' | 'fiber'
export type LayoutDirection = 'TB' | 'LR'

export interface NodeRef {
  type: NodeType
  id: string
}

export interface SnapshotSite {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
}

export interface SnapshotLoadBalancer {
  id: string
  name: string
  ip: string
  lan_ip: string | null
  hw_model: string | null
  algorithm: string
  status: string
  uptime: string | null
  latitude: number | null
  longitude: number | null
  site_id: string | null
  site_name: string | null
  wan_count: number
  lan_count: number
  wan_links: Record<string, unknown>[]
  lan_links: Record<string, unknown>[]
}

export interface SnapshotRouter {
  id: string
  name: string
  ip: string
  lan_ip: string | null
  hw_model: string | null
  status: string
  uptime: string | null
  ros_version: string | null
  latitude: number | null
  longitude: number | null
  site_id: string | null
  site_name: string | null
  uplink_type: string | null
  uplink_id: string | null
  client_count: number
  active_client_count: number
  suspended_client_count: number
  online_client_count: number
}

export interface SnapshotAccessPoint {
  id: string
  name: string
  role: ApRole
  link_mode: 'ptmp' | 'ptp'
  ip: string | null
  vendor: string | null
  model: string | null
  ssid: string | null
  frequency_mhz: number | null
  channel_width_mhz: number | null
  rotation_deg: number
  beamwidth_deg: number | null
  coverage_radius_m: number | null
  antenna_height_m: number | null
  latitude: number | null
  longitude: number | null
  site_id: string | null
  site_name: string | null
  router_id: string | null
  status: string
  reachable: boolean
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
  tx_bps: number | null
  rx_bps: number | null
  connected_stations: number | null
  uptime_seconds: number | null
  cpu_load: number | null
  error: string | null
  client_count: number
}

export interface SnapshotClient {
  id: string
  full_name: string
  cedula: string
  phone: string | null
  medium: string
  access_method: string
  active: boolean
  connection_online: boolean | null
  latency_ms: number | null
  scheduled_suspension: string | null
  scheduled_reactivation: string | null
  latitude: number | null
  longitude: number | null
  router_id: string | null
  access_point_id: string | null
  site_id: string | null
  plan_name: string | null
  ip: string | null
}

export interface SnapshotLink {
  id: string
  kind: LinkKind
  source_type: NodeType
  source_id: string
  target_type: NodeType
  target_id: string
  label: string | null
  derived: boolean
  metadata_json: Record<string, unknown> | null
}

export interface SnapshotAlert {
  code: string
  severity: 'critical' | 'warning' | 'info'
  node_key: string
  node_name: string
  message: string
}

export interface TopologySnapshot {
  generated_at: string
  sites: SnapshotSite[]
  load_balancers: SnapshotLoadBalancer[]
  routers: SnapshotRouter[]
  access_points: SnapshotAccessPoint[]
  clients: SnapshotClient[]
  links: SnapshotLink[]
  alerts: SnapshotAlert[]
}

export interface MapFiltersState {
  siteId: string
  routerId: string
  medium: MediumFilter
  layers: {
    load_balancers: boolean
    routers: boolean
    aps: boolean
    ptp: boolean
    clients: boolean
    links: boolean
  }
  showSectors: boolean
  sectorOpacity: number
  sectorInvertPalette: boolean
  showTraffic: boolean
  layoutDirection: LayoutDirection
  hiddenNodes: string[]
}

export const DEFAULT_FILTERS: MapFiltersState = {
  siteId: '',
  routerId: '',
  medium: 'all',
  layers: {
    load_balancers: true,
    routers: true,
    aps: true,
    ptp: true,
    clients: true,
    links: true,
  },
  showSectors: false,
  sectorOpacity: 0.56,
  sectorInvertPalette: false,
  showTraffic: true,
  layoutDirection: 'TB',
  hiddenNodes: [],
}

export interface MapViewportState {
  map?: { lat: number; lng: number; zoom: number }
  canvas?: { x: number; y: number; zoom: number }
}

export interface MapViewItem {
  id: string
  name: string
  description: string | null
  is_default: boolean
  view_mode: ViewMode
  map_style: MapStyle
  filters: Partial<MapFiltersState> | null
  viewport: MapViewportState | null
  node_positions: Record<string, { x: number; y: number }> | null
  included_nodes: string[] | null
  annotations: Record<string, unknown>[] | null
  created_by_id: string | null
  created_at: string
  updated_at: string
}

export type SelectionTarget =
  | { kind: 'node'; nodeType: NodeType; id: string }
  | { kind: 'link'; id: string }
  | null

export const makeNodeKey = (type: NodeType, id: string) => `${type}:${id}`

export function parseNodeKey(key: string): NodeRef | null {
  const idx = key.indexOf(':')
  if (idx === -1) return null
  const type = key.slice(0, idx) as NodeType
  const id = key.slice(idx + 1)
  if (!['load_balancer', 'router', 'ap', 'client'].includes(type) || !id) return null
  return { type, id }
}

/** Color hexadecimal por estado de dispositivo. */
export function statusHex(status?: string | null): string {
  switch (status) {
    case 'online':
      return '#10b981'
    case 'degraded':
    case 'tunnel_down':
      return '#f59e0b'
    case 'offline':
    case 'no_internet':
      return '#ef4444'
    default:
      return '#64748b'
  }
}

export function statusLabel(status?: string | null): string {
  switch (status) {
    case 'online':
      return 'En línea'
    case 'degraded':
      return 'Degradado'
    case 'tunnel_down':
      return 'Túnel caído'
    case 'offline':
      return 'Fuera de línea'
    case 'no_internet':
      return 'Sin Internet'
    default:
      return 'Sin dato'
  }
}

/** Color según calidad de señal RF (dBm). */
export function signalColor(dbm?: number | null): string {
  if (dbm == null) return '#38bdf8'
  if (dbm >= -65) return '#10b981'
  if (dbm >= -75) return '#22c55e'
  if (dbm >= -82) return '#f59e0b'
  return '#ef4444'
}

export function formatBps(bps?: number | null): string {
  if (bps == null || !Number.isFinite(bps)) return '—'
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(0)} Kbps`
  return `${Math.round(bps)} bps`
}

export function formatUptimeSeconds(sec?: number | null): string {
  if (sec == null || sec < 0) return '—'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

/** Distancia Haversine en metros entre dos coordenadas lat/lng. */
export function haversineMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLng = toRad(b[1] - a[1])
  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const h = sinLat * sinLat + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * sinLng * sinLng
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function formatDistance(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`
}

export const LINK_KIND_LABEL: Record<LinkKind, string> = {
  ptp: 'Enlace PtP',
  ap: 'Sectorial / PtMP',
  uplink: 'Uplink / Troncal',
  fiber: 'Fibra óptica',
  ethernet: 'Cable / Ethernet',
}

export const LINK_KIND_COLOR: Record<LinkKind, string> = {
  ptp: '#f97316',
  ap: '#22c55e',
  uplink: '#8b5cf6',
  fiber: '#06b6d4',
  ethernet: '#3b82f6',
}
