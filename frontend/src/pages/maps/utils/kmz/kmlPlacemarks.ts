/**
 * Placemarks KML por tipo de equipo (sitios, balanceadores, routers, puntos de acceso, sectores y clientes).
 */
import { sectorPolygonPoints } from '../../geo/mapTiles'
import { formatBps, formatDistance, formatUptimeSeconds, statusHex, statusLabel, type SnapshotAccessPoint, type SnapshotClient, type SnapshotLoadBalancer, type SnapshotRouter } from '../../types'
import type { KmzExportInput } from './kmzTypes'
import { escapeXml, escapeCdata, buildDescriptionHtml, buildExtendedData, coordStr } from './kmzXml'
import { clientStatusKey, clientStatusColor, clientStatusText, normalizeStatusKey } from './kmzStatus'
export function addSitesFolder(folders: string[], registerStyle: (id: string) => string, validSites: KmzExportInput['sites']): void {
  // 1. Sitios / Torres
  if (validSites.length > 0) {
    const styleId = registerStyle('site')
    const placemarks = validSites
      .map((s) => {
        const desc = buildDescriptionHtml('Sitio / Torre', '#0ea5e9', [
          ['Nombre', s.name],
          ['Coordenadas', `${s.latitude!.toFixed(6)}, ${s.longitude!.toFixed(6)}`],
        ])
        const ext = buildExtendedData({ type: 'site', id: s.id, name: s.name })
        return (
          `    <Placemark>\n` +
          `      <name>${escapeXml(s.name)}</name>\n` +
          `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
          `      <styleUrl>#${styleId}</styleUrl>\n` +
          ext +
          `      <Point><coordinates>${coordStr(s.latitude!, s.longitude!)}</coordinates></Point>\n` +
          `    </Placemark>`
        )
      })
      .join('\n')
    folders.push(`  <Folder>\n    <name>Sitios / Torres (${validSites.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

export function addLoadBalancersFolder(folders: string[], registerStyle: (id: string) => string, validLbs: SnapshotLoadBalancer[]): void {
  // 2. Balanceadores
  if (validLbs.length > 0) {
    const placemarks = validLbs
      .map((lb: SnapshotLoadBalancer) => {
        const sKey = normalizeStatusKey(lb.status)
        const styleId = registerStyle(`lb_${sKey}`)
        const desc = buildDescriptionHtml(statusLabel(lb.status), statusHex(lb.status), [
          ['Tipo', 'Balanceador'],
          ['IP gestión', lb.ip],
          ['IP LAN', lb.lan_ip],
          ['Modelo', lb.hw_model],
          ['Algoritmo', lb.algorithm],
          ['Sitio', lb.site_name],
          ['Interfaces', `${lb.wan_count} WAN / ${lb.lan_count} LAN`],
          ['Uptime', lb.uptime],
        ])
        const ext = buildExtendedData({
          type: 'load_balancer',
          id: lb.id,
          status: lb.status,
          ip: lb.ip,
          lan_ip: lb.lan_ip,
          model: lb.hw_model,
          site: lb.site_name,
        })
        return (
          `    <Placemark>\n` +
          `      <name>${escapeXml(lb.name)}</name>\n` +
          `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
          `      <styleUrl>#${styleId}</styleUrl>\n` +
          ext +
          `      <Point><coordinates>${coordStr(lb.latitude!, lb.longitude!)}</coordinates></Point>\n` +
          `    </Placemark>`
        )
      })
      .join('\n')
    folders.push(`  <Folder>\n    <name>Balanceadores (${validLbs.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

export function addRoutersFolder(folders: string[], registerStyle: (id: string) => string, validRouters: SnapshotRouter[]): void {
  // 3. Routers
  if (validRouters.length > 0) {
    const placemarks = validRouters
      .map((r: SnapshotRouter) => {
        const sKey = normalizeStatusKey(r.status)
        const styleId = registerStyle(`router_${sKey}`)
        const desc = buildDescriptionHtml(statusLabel(r.status), statusHex(r.status), [
          ['Tipo', 'Router'],
          ['IP gestión', r.ip],
          ['IP LAN', r.lan_ip],
          ['Modelo', r.hw_model],
          ['RouterOS', r.ros_version],
          ['Sitio', r.site_name],
          ['Clientes', `${r.online_client_count} en línea / ${r.active_client_count} activos / ${r.client_count} total`],
          ['Uptime', r.uptime],
        ])
        const ext = buildExtendedData({
          type: 'router',
          id: r.id,
          status: r.status,
          ip: r.ip,
          lan_ip: r.lan_ip,
          model: r.hw_model,
          site: r.site_name,
          clients_total: r.client_count,
          clients_online: r.online_client_count,
        })
        return (
          `    <Placemark>\n` +
          `      <name>${escapeXml(r.name)}</name>\n` +
          `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
          `      <styleUrl>#${styleId}</styleUrl>\n` +
          ext +
          `      <Point><coordinates>${coordStr(r.latitude!, r.longitude!)}</coordinates></Point>\n` +
          `    </Placemark>`
        )
      })
      .join('\n')
    folders.push(`  <Folder>\n    <name>Routers (${validRouters.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

export function addAccessPointFolders(folders: string[], registerStyle: (id: string) => string, options: KmzExportInput['options'], ptmpAps: SnapshotAccessPoint[], ptpAps: SnapshotAccessPoint[]): void {
  const renderApPlacemark = (ap: SnapshotAccessPoint, isPtp: boolean) => {
    const sKey = normalizeStatusKey(ap.status)
    const styleId = registerStyle(`${isPtp ? 'ptp' : 'ap'}_${sKey}`)
    const effectiveHeight = ap.antenna_height_m ?? options.defaultApHeightM
    const heightLabel =
      ap.antenna_height_m != null
        ? `${ap.antenna_height_m} m AGL`
        : `${options.defaultApHeightM} m AGL (defecto)`
    const freqText = ap.frequency_mhz
      ? `${ap.frequency_mhz} MHz${ap.channel_width_mhz ? ` (${ap.channel_width_mhz} MHz)` : ''}`
      : null
    const desc = buildDescriptionHtml(statusLabel(ap.status), statusHex(ap.status), [
      ['Tipo', isPtp ? (ap.role === 'station' ? 'PtP — Estación' : 'PtP — AP') : 'Punto de Acceso (PtMP)'],
      ['IP', ap.ip],
      ['Fabricante / Modelo', [ap.vendor, ap.model].filter(Boolean).join(' ') || null],
      ['SSID', ap.ssid],
      ['Frecuencia', freqText],
      ['Altura torre / antena', heightLabel],
      ['Azimut / Apertura', !isPtp ? `${ap.rotation_deg ?? 0}° / ${ap.beamwidth_deg ?? 90}° (${formatDistance(ap.coverage_radius_m ?? 1500)})` : null],
      ['Señal / Ruido', ap.signal_dbm != null ? `${ap.signal_dbm} dBm${ap.noise_dbm != null ? ` / ${ap.noise_dbm} dBm` : ''}` : null],
      ['CCQ', ap.ccq != null ? `${ap.ccq}%` : null],
      ['Estaciones SNMP', ap.connected_stations != null ? String(ap.connected_stations) : null],
      ['Tráfico TX / RX', ap.tx_bps != null || ap.rx_bps != null ? `${formatBps(ap.tx_bps)} / ${formatBps(ap.rx_bps)}` : null],
      ['Uptime', formatUptimeSeconds(ap.uptime_seconds) !== '—' ? formatUptimeSeconds(ap.uptime_seconds) : null],
      ['Sitio', ap.site_name],
    ])
    const ext = buildExtendedData({
      type: isPtp ? 'ptp_ap' : 'ap',
      id: ap.id,
      role: ap.role,
      link_mode: ap.link_mode,
      status: ap.status,
      ip: ap.ip,
      vendor: ap.vendor,
      model: ap.model,
      ssid: ap.ssid,
      frequency_mhz: ap.frequency_mhz,
      channel_width_mhz: ap.channel_width_mhz,
      antenna_height_m: effectiveHeight,
      azimuth_deg: ap.rotation_deg,
      beamwidth_deg: ap.beamwidth_deg,
      coverage_radius_m: ap.coverage_radius_m,
      signal_dbm: ap.signal_dbm,
      ccq: ap.ccq,
      connected_stations: ap.connected_stations,
    })
    const pointXml = options.include3dTowers
      ? `      <Point>\n        <extrude>1</extrude>\n        <altitudeMode>relativeToGround</altitudeMode>\n        <coordinates>${coordStr(ap.latitude!, ap.longitude!, effectiveHeight)}</coordinates>\n      </Point>\n`
      : `      <Point><coordinates>${coordStr(ap.latitude!, ap.longitude!)}</coordinates></Point>\n`
    return (
      `    <Placemark>\n` +
      `      <name>${escapeXml(ap.name)}</name>\n` +
      `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
      `      <styleUrl>#${styleId}</styleUrl>\n` +
      ext +
      pointXml +
      `    </Placemark>`
    )
  }

  // 4. Puntos de Acceso PtMP
  if (ptmpAps.length > 0) {
    const placemarks = ptmpAps.map((ap) => renderApPlacemark(ap, false)).join('\n')
    folders.push(`  <Folder>\n    <name>Puntos de Acceso PtMP (${ptmpAps.length})</name>\n${placemarks}\n  </Folder>`)
  }

  // 5. Equipos PtP
  if (ptpAps.length > 0) {
    const placemarks = ptpAps.map((ap) => renderApPlacemark(ap, true)).join('\n')
    folders.push(`  <Folder>\n    <name>Equipos PtP (${ptpAps.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

export function addSectorsFolder(folders: string[], options: KmzExportInput['options'], ptmpAps: SnapshotAccessPoint[]): void {
  // 6. Conos de cobertura RF (Polígonos)
  if (options.includeSectors && ptmpAps.length > 0) {
    const placemarks = ptmpAps
      .map((ap) => {
        const sKey = normalizeStatusKey(ap.status)
        const beam = ap.beamwidth_deg ?? 90
        const radius = ap.coverage_radius_m ?? 1500
        const rot = ap.rotation_deg ?? 0
        const pts = sectorPolygonPoints(ap.latitude!, ap.longitude!, rot, beam, radius, 32)
        // Asegurar anillo cerrado en KML
        const first = pts[0]
        const last = pts[pts.length - 1]
        if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
          pts.push(first)
        }
        const coords = pts.map(([la, lo]) => coordStr(la, lo)).join(' ')
        const desc = buildDescriptionHtml('Cobertura RF', statusHex(ap.status), [
          ['AP', ap.name],
          ['Azimut', `${rot}°`],
          ['Apertura', `${beam}°`],
          ['Alcance', formatDistance(radius)],
          ['Frecuencia', ap.frequency_mhz ? `${ap.frequency_mhz} MHz` : null],
          ['SSID', ap.ssid],
        ])
        return (
          `    <Placemark>\n` +
          `      <name>${escapeXml(`Cobertura ${ap.name}`)}</name>\n` +
          `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
          `      <styleUrl>#sector_${sKey}</styleUrl>\n` +
          `      <Polygon>\n` +
          `        <tessellate>1</tessellate>\n` +
          `        <altitudeMode>clampToGround</altitudeMode>\n` +
          `        <outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs>\n` +
          `      </Polygon>\n` +
          `    </Placemark>`
        )
      })
      .join('\n')
    folders.push(`  <Folder>\n    <name>Cobertura RF (${ptmpAps.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

export function addClientsFolder(folders: string[], registerStyle: (id: string) => string, validClients: SnapshotClient[]): void {
  // 7. Clientes
  if (validClients.length > 0) {
    const placemarks = validClients
      .map((c: SnapshotClient) => {
        const cKey = clientStatusKey(c)
        const styleId = registerStyle(`client_${cKey}`)
        const desc = buildDescriptionHtml(clientStatusText(cKey), clientStatusColor(cKey), [
          ['Cliente', c.full_name],
          ['IP', c.ip],
          ['Plan', c.plan_name],
          ['Medio', c.medium === 'fiber' ? 'Fibra óptica' : 'Radio'],
          ['Acceso', c.access_method],
          ['Latencia', c.latency_ms != null ? `${Math.round(c.latency_ms)} ms` : null],
          ['Teléfono', c.phone],
        ])
        const ext = buildExtendedData({
          type: 'client',
          id: c.id,
          status: cKey,
          ip: c.ip,
          plan: c.plan_name,
          medium: c.medium,
          access_method: c.access_method,
        })
        return (
          `    <Placemark>\n` +
          `      <name>${escapeXml(c.full_name)}</name>\n` +
          `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
          `      <styleUrl>#${styleId}</styleUrl>\n` +
          ext +
          `      <Point><coordinates>${coordStr(c.latitude!, c.longitude!)}</coordinates></Point>\n` +
          `    </Placemark>`
        )
      })
      .join('\n')
    folders.push(`  <Folder>\n    <name>Clientes (${validClients.length})</name>\n${placemarks}\n  </Folder>`)
  }
}

