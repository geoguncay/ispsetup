export type PortRole = 'wan' | 'clients' | 'pppoe' | 'bridge' | 'free'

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
}

export interface TopologyBridge {
  name: string
  ports: string[]
  addresses: string[]
  dhcp_server: boolean
  pppoe_server: boolean
  is_uplink: boolean
}

export interface TopologyNeighbor {
  type: 'router' | 'load_balancer'
  id: string
  name: string
  ip: string
  status: string | null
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
  pppoe_servers: Array<{ interface: string; service_name: string | null }>
  vlans: Array<{ name: string; vlan_id: number | null; interface: string; addresses: string[] }>
  neighbors: DetectedDevice[]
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
  bridge: 'Bridge',
  free: 'Libre',
}

export const ROLE_CLASS: Record<PortRole, string> = {
  wan: 'border-brand-400/50 bg-brand-500/15 text-brand-300',
  clients: 'border-violet-400/50 bg-violet-500/15 text-violet-300',
  pppoe: 'border-amber-400/50 bg-amber-500/15 text-amber-300',
  bridge: 'border-slate-400/40 bg-slate-500/15 text-slate-300',
  free: 'border-border/60 bg-secondary/40 text-muted-foreground',
}

export const UPLINK_VIA_LABEL: Record<TopologyUplink['via'], string> = {
  dhcp: 'DHCP',
  static: 'IP estática',
  pppoe: 'PPPoE',
}
