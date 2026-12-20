import type { NetworkFingerprint } from '@/pages/devices/shared/NetworkIdentityPanel'
import type { DeviceAlertConfig } from '@/pages/devices/shared/DeviceAlertsPanel'

export interface WanLink {
  interface: string
  name?: string | null
  mode?: 'static' | 'dhcp' // ausente en enlaces guardados antes de existir el modo = 'static'
  gateway: string | null
  address?: string | null
  speed_mbps?: number | null
  weight: number
  priority: number
}

export interface LanConfig {
  name: string | null
  interfaces: string[]
  use_bridge: boolean
  bridge_name: string
  vlan_id: number | null
  address: string
  dhcp: { range_start: string; range_end: string; lease_hours: number } | null
  /** Vacío = los clientes usan el router. */
  client_dns: string[]
  isolated: boolean
  download_limit_mbps: number | null
  upload_limit_mbps: number | null
  client_download_limit_mbps: number | null
  client_upload_limit_mbps: number | null
}

/** Parte de la configuración del asistente que no son los enlaces WAN ni el algoritmo. */
export interface NetworkConfig {
  classifier: 'both-addresses' | 'both-addresses-and-ports'
  failover_interval: number
  /** DNS que usa el router. */
  dns_servers: string[]
  lans: LanConfig[]
  routes: Array<{ destination: string; gateway: string }>
}

export interface LoadBalancer {
  id: string
  name: string
  ip: string
  api_port: number
  api_username: string
  api_timeout: number
  api_attempts: number
  api_ssl: boolean
  api_debug: boolean
  hw_model: string | null
  notes: string | null
  latitude: number | null
  longitude: number | null
  site_id?: string | null
  site_name?: string | null
  zerotier_node_id?: string | null
  access_type?: string | null
  lan_ip?: string | null
  default_wan_interface?: string | null
  ping_target?: string | null
  bandwidth_up?: number | null
  bandwidth_down?: number | null
  effective_lan_ip?: string | null
  effective_access_type?: string | null
  network_fingerprint?: NetworkFingerprint | null
  alert_config?: Partial<DeviceAlertConfig> | null
  algorithm: 'pcc' | 'failover'
  wan_links: WanLink[] | null
  lan_links?: LanLink[] | null
  network_config?: NetworkConfig | null
  last_applied_config?: {
    algorithm: 'pcc' | 'failover'
    wan_links: WanLink[]
    lan_links?: LanLink[]
    network_config?: NetworkConfig
  } | null
  last_script_source: string | null
  last_script_applied_at: string | null
  last_script_status: string | null
  alert_notifications?: boolean
  status?: 'online' | 'offline' | 'tunnel_down' | 'degraded' | 'no_internet' | 'unknown' | null
  uptime?: string | null
  ros_version?: string | null
  internet_ok?: boolean | null
  wans_down?: string[]
}

export interface LbInterface {
  name: string
  running: boolean
  disabled: boolean
  rx_bytes: number
  tx_bytes: number
  rx_rate: number
  tx_rate: number
  address?: string | null
  gateway?: string | null
}

export interface ScriptRun {
  id: string
  origin: 'template' | 'custom'
  algorithm: string | null
  source: string
  success: boolean
  output: string | null
  executed_by_name: string | null
  created_at: string
}

export interface ApplyResult {
  success: boolean
  message: string
  source: string
  output?: string | null
}

export type LbProfileTab = 'info' | 'balanceo' | 'estadisticas' | 'trafico' | 'topologia' | 'historial'

export type PortEventType =
  | 'link_down' | 'link_up' | 'disabled' | 'enabled'
  | 'ip_changed' | 'gateway_changed'
  | 'link_added' | 'link_removed' | 'link_updated' | 'algorithm_changed'
  | 'lan_added' | 'lan_removed' | 'lan_updated'

export interface PortEvent {
  id: string
  interface_name: string
  event_type: PortEventType
  duration_seconds: number | null
  detail: string | null
  actor_name: string | null
  created_at: string
}

export interface LanLink {
  interface: string
  name?: string | null
}

export interface LanClient {
  address: string | null
  mac: string | null
  hostname: string | null
  status: string | null
}

export interface LanDetails {
  interface: string
  addresses: string[]
  dhcp: {
    server: string
    pool: string | null
    pool_ranges: string | null
    pool_size: number
    in_use: number
    clients: LanClient[]
  } | null
  top_clients: Array<{ address: string; rate_bps: number; connections: number }>
}

/** Interfaz donde quedan la IP, el DHCP y las reglas PCC de una LAN. */
export function lanInterface(lan: LanConfig): string {
  if (lan.use_bridge) return lan.bridge_name
  return lan.vlan_id ? `vlan${lan.vlan_id}` : lan.interfaces[0]
}
