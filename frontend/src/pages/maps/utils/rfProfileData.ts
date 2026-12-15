/**
 * Resuelve los extremos del Panel Unificado de Perfil RF / Zona de Fresnel
 * a partir del snapshot de topología y la selección actual.
 */
import type { RfEndpoint } from '../components/RfLinkProfileDock'
import type { NodeType, SelectionTarget, SnapshotLink, TopologySnapshot } from '../types'

export interface RfProfileData {
  selectionKey: string
  autoOpen: boolean
  fromNode: boolean
  link: SnapshotLink | null
  source: RfEndpoint
  targets: RfEndpoint[]
}

function toEndpoint(raw: TopologySnapshot, type: NodeType, id: string): RfEndpoint | null {
  if (type === 'ap') {
    const a = raw.access_points.find((x) => x.id === id)
    if (!a || a.latitude == null || a.longitude == null) return null
    return {
      id: `ap:${a.id}`,
      nodeType: 'ap',
      nodeId: a.id,
      name: a.name,
      lat: a.latitude,
      lng: a.longitude,
      kindLabel: a.role === 'station' ? 'Station' : a.link_mode === 'ptp' ? 'AP PtP' : 'AP Sector',
      ip: a.ip,
      frequencyMhz: a.frequency_mhz,
      channelWidthMhz: a.channel_width_mhz,
      antennaHeightM: a.antenna_height_m,
      signalDbm: a.signal_dbm,
      noiseDbm: a.noise_dbm,
      ccq: a.ccq,
      rxBps: a.rx_bps,
      txBps: a.tx_bps,
    }
  }
  if (type === 'client') {
    const c = raw.clients.find((x) => x.id === id)
    if (!c || c.latitude == null || c.longitude == null) return null
    return {
      id: `client:${c.id}`,
      nodeType: 'client',
      nodeId: c.id,
      name: c.full_name,
      lat: c.latitude,
      lng: c.longitude,
      kindLabel: 'Estación',
      ip: c.ip,
    }
  }
  if (type === 'router') {
    const r = raw.routers.find((x) => x.id === id)
    if (!r || r.latitude == null || r.longitude == null) return null
    return {
      id: `router:${r.id}`,
      nodeType: 'router',
      nodeId: r.id,
      name: r.name,
      lat: r.latitude,
      lng: r.longitude,
      kindLabel: 'Router',
      ip: r.lan_ip || r.ip,
    }
  }
  const lb = raw.load_balancers.find((x) => x.id === id)
  if (!lb || lb.latitude == null || lb.longitude == null) return null
  return {
    id: `load_balancer:${lb.id}`,
    nodeType: 'load_balancer',
    nodeId: lb.id,
    name: lb.name,
    lat: lb.latitude,
    lng: lb.longitude,
    kindLabel: 'Balanceador',
    ip: lb.lan_ip || lb.ip,
  }
}

export function buildRfProfileData(
  raw: TopologySnapshot | undefined,
  selection: SelectionTarget,
): RfProfileData | null {
  if (!raw || !selection) return null

  if (selection.kind === 'link') {
    const link = raw.links.find((l) => l.id === selection.id)
    if (!link) return null
    const src = toEndpoint(raw, link.source_type, link.source_id)
    const dst = toEndpoint(raw, link.target_type, link.target_id)
    if (!src || !dst) return null
    return {
      selectionKey: `link:${link.id}`,
      autoOpen: true,
      fromNode: false,
      link,
      source: src,
      targets: [dst],
    }
  }

  if (selection.kind === 'node' && selection.nodeType === 'ap') {
    const src = toEndpoint(raw, 'ap', selection.id)
    if (!src) return null
    const targets: RfEndpoint[] = []
    const seen = new Set<string>()
    for (const l of raw.links) {
      if (l.source_type === 'ap' && l.source_id === selection.id) {
        const ep = toEndpoint(raw, l.target_type, l.target_id)
        if (ep && !seen.has(ep.id)) {
          seen.add(ep.id)
          targets.push(ep)
        }
      } else if (l.target_type === 'ap' && l.target_id === selection.id && l.kind === 'ptp') {
        const ep = toEndpoint(raw, l.source_type, l.source_id)
        if (ep && !seen.has(ep.id)) {
          seen.add(ep.id)
          targets.push(ep)
        }
      }
    }
    for (const c of raw.clients) {
      if (c.access_point_id === selection.id) {
        const ep = toEndpoint(raw, 'client', c.id)
        if (ep && !seen.has(ep.id)) {
          seen.add(ep.id)
          targets.push(ep)
        }
      }
    }
    if (targets.length === 0) return null
    return {
      selectionKey: `ap:${selection.id}`,
      autoOpen: false,
      fromNode: true,
      link: null,
      source: src,
      targets,
    }
  }

  return null
}
