export type PortRole = 'wan' | 'clients' | 'pppoe' | 'transit' | 'bridge' | 'free'

export interface TopologyPort {
  name: string
  type: string | null
  running: boolean
  disabled: boolean
  comment: string | null
  role: PortRole
  bridge: string | null
  addresses: string[]
}

export interface TopologyUplink {
  interface: string
  gateway: string | null
  via: 'dhcp' | 'static' | 'pppoe'
  state_port: string | null
  addresses: string[]
  is_vpn?: boolean
  running?: boolean
  disabled?: boolean
}

export interface TopologyTunnel {
  name: string
  type: string | null
  tunnel_kind: 'zerotier' | 'wireguard' | 'vpn' | null
  running: boolean
  disabled: boolean
  addresses: string[]
  is_management: boolean
}

export interface TopologyManagement {
  host: string | null
  interface: string | null
  is_vpn: boolean
  access_type: string | null
  lan_ip?: string | null
  effective_lan_ip?: string | null
}

export interface TopologyBridge {
  name: string
  ports: string[]
  addresses: string[]
  dhcp_server: boolean
  pppoe_server: boolean
  is_uplink: boolean
}

export interface TopologyLinkInfo {
  lan_interface: string | null
  lan_name: string | null
  lan_network: string | null
  child_ip: string | null
  child_interface: string | null
}

export interface TopologyNeighbor {
  type: 'router' | 'load_balancer'
  id: string
  name: string
  ip: string
  lan_ip?: string | null
  access_type?: string | null
  link_info?: TopologyLinkInfo | null
  status: string | null
  clients?: number
}

export interface InferredUpstream {
  type: 'router' | 'load_balancer'
  id: string
  name: string
  gateway: string
  interface: string | null
  remote_interface: string | null
  lan_name: string | null
}

export interface DetectedDevice {
  interfaces: string[]
  address: string | null
  mac: string | null
  identity: string | null
  platform: string | null
  board: string | null
  version: string | null
  kind: 'mikrotik' | 'other'
  match: { type: 'router' | 'load_balancer'; id: string; name: string } | null
  matched_by?: 'mac' | 'local_ip' | 'ros_identity' | 'name' | null
  suggestion: 'upstream' | 'downstream' | null
}

export interface TopologyAlert {
  severity: 'critical' | 'warning' | 'info'
  code: string
  message: string
}

export interface RouterTopology {
  ports: TopologyPort[]
  uplinks: TopologyUplink[]
  bridges: TopologyBridge[]
  tunnels?: TopologyTunnel[]
  management?: TopologyManagement
  pppoe_servers: Array<{ interface: string; service_name: string | null }>
  vlans: Array<{ name: string; vlan_id: number | null; interface: string; addresses: string[] }>
  neighbors: DetectedDevice[]
  inferred_upstream?: InferredUpstream | null
  alerts: TopologyAlert[]
  upstream: TopologyNeighbor | null
  downstream: TopologyNeighbor[]
  clients: { static: number; pppoe: number }
}

export type InterfaceRates = Record<string, { rx_rate: number; tx_rate: number }>

export const ROLE_LABEL: Record<PortRole, string> = {
  wan: 'Salida a Internet',
  clients: 'Clientes',
  pppoe: 'Servidor PPPoE',
  transit: 'Tránsito / Enlace',
  bridge: 'Bridge',
  free: 'Libre',
}

export const ROLE_CLASS: Record<PortRole, string> = {
  wan: 'border-brand-400/50 bg-brand-500/15 text-brand-300',
  clients: 'border-violet-400/50 bg-violet-500/15 text-violet-300',
  pppoe: 'border-amber-400/50 bg-amber-500/15 text-amber-300',
  transit: 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300',
  bridge: 'border-slate-400/40 bg-slate-500/15 text-slate-300',
  free: 'border-border/60 bg-secondary/40 text-muted-foreground',
}

export const UPLINK_VIA_LABEL: Record<TopologyUplink['via'], string> = {
  dhcp: 'DHCP',
  static: 'IP estática',
  pppoe: 'PPPoE',
}

export const MATCHED_BY_LABEL: Record<NonNullable<DetectedDevice['matched_by']>, string> = {
  mac: 'MAC',
  local_ip: 'IP local',
  ros_identity: 'Identidad',
  name: 'Nombre',
}
