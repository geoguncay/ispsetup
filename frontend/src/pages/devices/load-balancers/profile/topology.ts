import { wanRoleLabels } from './wanRoles'
import { lanInterface, type LanConfig, type LbInterface, type LoadBalancer, type WanLink } from './types'

export type LinkState = 'up' | 'down' | 'disabled' | 'unknown'
export type PortUse = 'wan' | 'lan' | 'free'

export interface TopologyPort {
  name: string
  use: PortUse
  state: LinkState
}

export interface TopologyWan {
  link: WanLink
  state: LinkState
  roleLabel: string
  address: string | null
  gateway: string | null
  rxRate: number | null
  txRate: number | null
}

export interface TopologyLan {
  title: string
  ports: string[]
  /** null = LAN definida sin configuración del asistente */
  config: LanConfig | null
}

const PHYSICAL_PORT = /^(ether|sfp|combo|wlan)/i

function stateOf(iface: LbInterface | undefined): LinkState {
  if (!iface) return 'unknown'
  if (iface.disabled) return 'disabled'
  return iface.running ? 'up' : 'down'
}

/**
 * Arma lo que dibuja la pestaña Topología a partir de la configuración guardada y del
 * último sondeo de interfaces. `online=false` deja todo "sin dato": el sondeo guardado
 * ya no representa al equipo.
 */
export function buildTopology(lb: LoadBalancer, interfaces: LbInterface[], online: boolean) {
  const live = new Map(online ? interfaces.map((i) => [i.name, i]) : [])
  const links = lb.wan_links ?? []
  const configured = lb.network_config?.lans ?? []
  const lans: TopologyLan[] = configured.length
    ? configured.map((lan, index) => ({
        title: `${lan.name || (configured.length > 1 ? `Red LAN ${index + 1}` : 'Red LAN')} · ${lanInterface(lan)}`,
        ports: lan.interfaces,
        config: lan,
      }))
    : (lb.lan_links ?? []).map((link) => ({ title: link.name || 'Red LAN', ports: [link.interface], config: null }))
  const lanPorts = [...new Set(lans.flatMap((l) => l.ports))]

  const wanNames = new Set(links.map((l) => l.interface))
  const lanNames = new Set(lanPorts)
  const names = new Set([
    ...interfaces.map((i) => i.name).filter((n) => PHYSICAL_PORT.test(n)),
    ...wanNames,
    ...lanNames,
  ])

  const ports: TopologyPort[] = [...names]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => ({
      name,
      use: wanNames.has(name) ? 'wan' : lanNames.has(name) ? 'lan' : 'free',
      state: stateOf(live.get(name)),
    }))

  const roles = wanRoleLabels(lb.algorithm || 'pcc', links)
  const wans: TopologyWan[] = links.map((link, index) => {
    const iface = live.get(link.interface)
    return {
      link,
      state: stateOf(iface),
      roleLabel: roles[index],
      address: iface?.address ?? link.address?.split('/')[0] ?? null,
      gateway: link.mode === 'dhcp' ? (iface?.gateway ?? null) : link.gateway,
      rxRate: iface?.running ? iface.rx_rate : null,
      txRate: iface?.running ? iface.tx_rate : null,
    }
  })

  return { ports, wans, lans }
}
