/** Tipos del asistente "Balancear": formulario, estado leído del equipo y conversión a la API. */
import type { LanConfig, LoadBalancer, NetworkConfig, WanLink } from '../types'

export interface DeviceState {
  ros_version: string | null
  supported: boolean
  board_name: string | null
  management_interface: string | null
  management_is_vpn?: boolean
  interfaces: Array<{ name: string; type: string | null; running: boolean; disabled: boolean }>
  addresses: Array<{ interface: string; address: string }>
  bridges: string[]
  bridge_ports: Array<{ bridge: string; interface: string }>
  dhcp_clients: Array<{ interface: string; gateway: string | null }>
  dhcp_servers: Array<{ name: string; interface: string; disabled: boolean }>
  dns: { servers: string[] }
}

export interface WanForm {
  name: string
  interface: string
  mode: 'static' | 'dhcp'
  address: string
  gateway: string
  speed: string
  weight: string
  priority: string
}

export interface LanForm {
  /** Identificador local para la lista; no se envía. */
  id: number
  name: string
  interfaces: string[]
  bridgeName: string
  vlanId: string
  address: string
  dhcpEnabled: boolean
  rangeStart: string
  rangeEnd: string
  leaseHours: string
  clientDns: string
  isolated: boolean
  downLimit: string
  upLimit: string
  clientDownLimit: string
  clientUpLimit: string
}

export const MAX_LANS = 8

export interface WizardForm {
  wans: WanForm[]
  lans: LanForm[]
  dns: string
  algorithm: 'pcc' | 'failover'
  classifier: NetworkConfig['classifier']
  failoverInterval: string
  routes: Array<{ destination: string; gateway: string }>
}

/** Se usa cuando no se puede leer el equipo: el formulario sigue disponible para guardar. */
export const OFFLINE_DEVICE: DeviceState = {
  ros_version: null, supported: false, board_name: null, management_interface: null,
  interfaces: [], addresses: [], bridges: [], bridge_ports: [], dhcp_clients: [], dhcp_servers: [],
  dns: { servers: [] },
}

/** Puertos que se ofrecen cuando no se pueden leer las interfaces del equipo. */
export const DEFAULT_PORTS = [...Array.from({ length: 10 }, (_, i) => `ether${i + 1}`), 'sfp-sfpplus1', 'sfp-sfpplus2']

/** Tipos de RouterOS que corresponden a hardware (los SFP también son "ether"). */
const PHYSICAL_TYPES = ['ether', 'wlan', 'wifi', 'lte']

/** Interfaces físicas del equipo, en su orden; sin conexión, los puertos por defecto. */
export function physicalPorts(device: DeviceState): string[] {
  const ports = device.interfaces.filter((i) => PHYSICAL_TYPES.includes(i.type ?? '')).map((i) => i.name)
  return ports.length ? ports : DEFAULT_PORTS
}

/** Puertos que se pueden elegir: sin los ya usados y conservando la selección actual. */
export function portOptions(ports: string[], selected: string[], usedElsewhere: string[]): string[] {
  const current = selected.filter(Boolean)
  const others = current.filter((name) => !ports.includes(name)) // guardado que no está en la lista
  return [...ports, ...others].filter((name) => current.includes(name) || !usedElsewhere.includes(name))
}

/** Suma máxima de pesos: cada unidad es una regla PCC. */
export const MAX_WEIGHT_SUM = 32

/** Mismo cálculo que `weights_from_speeds` del backend, para mostrar el peso antes de guardar. */
export function weightsFromSpeeds(speeds: number[]): number[] {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  const common = speeds.reduce(gcd)
  let weights = speeds.map((s) => s / common)
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  if (sum(weights) > MAX_WEIGHT_SUM) {
    const total = sum(speeds)
    weights = speeds.map((s) => Math.max(1, Math.round((s * MAX_WEIGHT_SUM) / total)))
    while (sum(weights) > MAX_WEIGHT_SUM) weights[weights.indexOf(Math.max(...weights))] -= 1
  }
  return weights
}

export const emptyWan = (priority: number): WanForm => ({
  name: '', interface: '', mode: 'static', address: '', gateway: '', speed: '', weight: '1', priority: String(priority),
})

const EMPTY_LAN: Omit<LanForm, 'id'> = {
  name: '', interfaces: [], bridgeName: 'bridge', vlanId: '', address: '192.168.88.1/24',
  dhcpEnabled: true, rangeStart: '192.168.88.10', rangeEnd: '192.168.88.254', leaseHours: '24', clientDns: '',
  isolated: false, downLimit: '', upLimit: '', clientDownLimit: '', clientUpLimit: '',
}

/** LAN adicional con un bridge y una red que todavía no usa ninguna otra. */
export function newLan(lans: LanForm[], deviceBridges: string[]): LanForm {
  const taken = [...deviceBridges, ...lans.map((l) => l.bridgeName)]
  let number = 2
  while (taken.includes(`bridge${number}`)) number += 1
  let octet = 89
  while (lans.some((l) => l.address.startsWith(`192.168.${octet}.`))) octet += 1
  return {
    ...EMPTY_LAN,
    id: Math.max(0, ...lans.map((l) => l.id)) + 1,
    bridgeName: `bridge${number}`,
    address: `192.168.${octet}.1/24`,
    rangeStart: `192.168.${octet}.10`,
    rangeEnd: `192.168.${octet}.254`,
  }
}

/**
 * Puertos que ya no se pueden elegir en la LAN `index`: los de las WAN y, si no usa VLAN,
 * los de otras LAN sin VLAN (un puerto sí puede llevar varias VLAN).
 */
export function portsTakenForLan(form: WizardForm, index: number): string[] {
  const wans = form.wans.map((w) => w.interface)
  if (form.lans[index].vlanId.trim()) return wans
  const untagged = form.lans.filter((l, i) => i !== index && !l.vlanId.trim()).flatMap((l) => l.interfaces)
  return [...wans, ...untagged]
}

const text = (value: number | null | undefined) => (value ? String(value) : '')

/** Primer nombre de bridge que no esté en la lista. */
export function freeBridgeName(taken: string[]): string {
  let name = 'bridge'
  for (let number = 2; taken.includes(name); number += 1) name = `bridge${number}`
  return name
}

function fromSaved(lan: LanConfig, id: number, bridgeName: string): LanForm {
  return {
    id,
    name: lan.name ?? '',
    interfaces: lan.interfaces,
    bridgeName,
    vlanId: text(lan.vlan_id),
    address: lan.address,
    dhcpEnabled: !!lan.dhcp,
    rangeStart: lan.dhcp?.range_start ?? '',
    rangeEnd: lan.dhcp?.range_end ?? '',
    leaseHours: String(lan.dhcp?.lease_hours ?? 24),
    clientDns: lan.client_dns.join(', '),
    isolated: lan.isolated,
    downLimit: text(lan.download_limit_mbps),
    upLimit: text(lan.upload_limit_mbps),
    clientDownLimit: text(lan.client_download_limit_mbps),
    clientUpLimit: text(lan.client_upload_limit_mbps),
  }
}

/** LAN única que ya tenga el equipo, para un balanceador que nunca pasó por el asistente. */
function fromDevice(lb: LoadBalancer, device: DeviceState): LanForm {
  const saved = lb.lan_links?.[0]?.interface ?? ''
  // Sin LAN registrada se parte del bridge "bridge" que traiga el equipo.
  const current = saved || 'bridge'
  // Sin lectura del equipo, una LAN llamada "bridge..." se trata como bridge.
  const isBridge = device.interfaces.length ? device.bridges.includes(current) : current.startsWith('bridge')
  const wans = (lb.wan_links ?? []).map((w) => w.interface)
  const members = device.bridge_ports
    .filter((p) => p.bridge === current && !wans.includes(p.interface))
    .map((p) => p.interface)
  const address = device.addresses.find((a) => a.interface === current)?.address
  const hasServer = device.dhcp_servers.some((s) => s.interface === current && !s.disabled)
  return {
    ...EMPTY_LAN,
    id: 1,
    name: lb.lan_links?.[0]?.name ?? '',
    interfaces: isBridge ? members : saved ? [saved] : [],
    bridgeName: isBridge ? current : freeBridgeName(device.bridges),
    address: address ?? EMPTY_LAN.address,
    // Si el equipo ya tiene un servidor DHCP en esa LAN no se propone crear otro.
    dhcpEnabled: !hasServer,
  }
}

/** Precarga con lo guardado; si el balanceador nunca pasó por el asistente, con lo que tiene el equipo. */
export function initialForm(lb: LoadBalancer, device: DeviceState): WizardForm {
  const saved = lb.network_config
  const bridges = [...device.bridges, ...(saved?.lans ?? []).filter((l) => l.use_bridge).map((l) => l.bridge_name)]
  const savedLans = (saved?.lans ?? []).map((lan, i) => {
    if (lan.use_bridge) return fromSaved(lan, i + 1, lan.bridge_name)
    const name = freeBridgeName(bridges)
    bridges.push(name)
    return fromSaved(lan, i + 1, name)
  })
  const wans: WanForm[] = (lb.wan_links ?? []).map((w) => ({
    name: w.name ?? '',
    interface: w.interface,
    mode: w.mode ?? 'static',
    address: w.address ?? device.addresses.find((a) => a.interface === w.interface)?.address ?? '',
    gateway: w.gateway ?? '',
    speed: w.speed_mbps ? String(w.speed_mbps) : '',
    weight: String(w.weight),
    priority: String(w.priority),
  }))
  while (wans.length < 2) wans.push(emptyWan(wans.length))

  const routerDns = saved?.dns_servers ?? (device.dns.servers.length ? device.dns.servers.slice(0, 4) : ['1.1.1.1', '8.8.8.8'])
  return {
    wans,
    lans: savedLans.length ? savedLans : [fromDevice(lb, device)],
    dns: routerDns.join(', '),
    algorithm: lb.algorithm || 'pcc',
    classifier: saved?.classifier ?? 'both-addresses-and-ports',
    failoverInterval: String(saved?.failover_interval ?? 10),
    routes: saved?.routes ?? [],
  }
}

const list = (value: string) => value.split(',').map((s) => s.trim()).filter(Boolean)
const optionalNumber = (value: string) => Number(value) || null

export function toPayload(form: WizardForm) {
  const wan_links: WanLink[] = form.wans.map((w) => ({
    name: w.name.trim() || null,
    interface: w.interface,
    mode: w.mode,
    address: w.mode === 'static' ? w.address.trim() || null : null,
    gateway: w.mode === 'static' ? w.gateway.trim() : null,
    speed_mbps: Number(w.speed) || null,
    weight: Number(w.weight) || 1,
    priority: Number(w.priority) || 0,
  }))
  const lans: LanConfig[] = form.lans.map((lan) => ({
    name: lan.name.trim() || null,
    interfaces: lan.interfaces,
    // Cada LAN es siempre un bridge formado por sus puertos.
    use_bridge: true,
    bridge_name: lan.bridgeName.trim() || 'bridge',
    vlan_id: optionalNumber(lan.vlanId),
    address: lan.address.trim(),
    dhcp: lan.dhcpEnabled
      ? { range_start: lan.rangeStart.trim(), range_end: lan.rangeEnd.trim(), lease_hours: Number(lan.leaseHours) }
      : null,
    client_dns: lan.dhcpEnabled ? list(lan.clientDns) : [],
    isolated: form.lans.length > 1 && lan.isolated,
    download_limit_mbps: optionalNumber(lan.downLimit),
    upload_limit_mbps: optionalNumber(lan.upLimit),
    client_download_limit_mbps: optionalNumber(lan.clientDownLimit),
    client_upload_limit_mbps: optionalNumber(lan.clientUpLimit),
  }))
  return {
    algorithm: form.algorithm,
    classifier: form.classifier,
    failover_interval: Number(form.failoverInterval),
    wan_links,
    lans,
    dns_servers: list(form.dns),
    routes: form.routes.map((r) => ({ destination: r.destination.trim(), gateway: r.gateway.trim() })),
  }
}

/** Comprobación mínima antes de enviar; el resto de las validaciones las hace el backend. */
export function formError(form: WizardForm): string | null {
  if (form.wans.some((w) => !w.interface.trim())) return 'WAN: indica la interfaz de cada proveedor'
  if (new Set(form.wans.map((w) => w.interface)).size !== form.wans.length) return 'WAN: no repitas interfaces'
  if (form.wans.some((w) => w.mode === 'static' && !w.gateway.trim())) return 'WAN: falta el gateway de un enlace con IP fija'
  for (const [index, lan] of form.lans.entries()) {
    const label = form.lans.length > 1 ? `LAN ${index + 1}` : 'LAN'
    if (lan.interfaces.length === 0) return `${label}: indica al menos una interfaz`
    if (!lan.address.includes('/')) return `${label}: escribe la IP con su máscara, p. ej. 192.168.88.1/24`
    const vlan = Number(lan.vlanId)
    if (lan.vlanId.trim() && (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094)) return `${label}: el ID de VLAN va de 1 a 4094`
  }
  if (!form.dns.trim()) return 'LAN: indica al menos un servidor DNS del router'
  const interval = Number(form.failoverInterval)
  if (!Number.isInteger(interval) || interval < 5 || interval > 300) return 'Balanceo: el intervalo debe estar entre 5 y 300 segundos'
  if (form.routes.some((r) => !r.destination.trim() || !r.gateway.trim())) return 'Rutas: completa o elimina las vacías'
  return null
}

/** El backend devuelve `detail` como texto o como la lista de errores de validación. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  const detail = (error as { response?: { data?: { detail?: string | Array<{ msg: string }> } } } | null)
    ?.response?.data?.detail
  if (Array.isArray(detail)) return detail.map((d) => String(d.msg).replace(/^Value error, /, '')).join('. ')
  return detail || fallback
}
