/**
 * Construcción del documento KML completo.
 */
import { sectorPolygonPoints } from '../../geo/mapTiles'
import { formatBps, formatDistance, formatUptimeSeconds, haversineMeters, LINK_KIND_COLOR, LINK_KIND_LABEL, makeNodeKey, statusHex, statusLabel, type LinkKind, type SnapshotAccessPoint, type SnapshotClient, type SnapshotLink, type SnapshotLoadBalancer, type SnapshotRouter } from '../../types'
import { rfStatusColor, rfStatusLabel } from '../kmzRfProfile'
import type { KmzExportInput } from './kmzTypes'
import { hasValidCoords, escapeXml, escapeCdata, hexToKmlColor, buildDescriptionHtml, buildExtendedData, coordStr } from './kmzXml'
import { clientStatusKey, clientStatusColor, clientStatusText, normalizeStatusKey } from './kmzStatus'
import { ICON_SPECS } from './kmzIcons'

/** Construye el documento XML KML 2.2 completo listo para empaquetarse como `doc.kml`. */
export function buildKmlDocument(input: KmzExportInput, usedStyleIds?: Set<string>): string {
  const { title, subtitle, companyName, statsSummary, filtered, sites, options, rfAnalyses, embeddedProfiles } = input
  const docTitle = title.trim() || `${companyName} — Mapa de Red`
  const metaParts = [companyName, subtitle?.trim(), statsSummary, `Exportado: ${new Date().toLocaleString()}`].filter(
    Boolean,
  )

  const registerStyle = (id: string) => {
    usedStyleIds?.add(id)
    return id
  }

  const validSites = options.includeSites ? sites.filter((s) => hasValidCoords(s.latitude, s.longitude)) : []
  const validLbs = filtered.loadBalancers.filter((lb) => hasValidCoords(lb.latitude, lb.longitude))
  const validRouters = filtered.routers.filter((r) => hasValidCoords(r.latitude, r.longitude))
  const validAps = filtered.accessPoints.filter((ap) => hasValidCoords(ap.latitude, ap.longitude))
  const ptmpAps = validAps.filter((ap) => !filtered.ptpApIds.has(ap.id))
  const ptpAps = validAps.filter((ap) => filtered.ptpApIds.has(ap.id))
  const validClients = options.includeClients
    ? filtered.clients.filter((c) => hasValidCoords(c.latitude, c.longitude))
    : []

  // Mapa de coordenadas y nombres para resolver los extremos de los enlaces
  const nodeGeo = new Map<string, { lat: number; lng: number; name: string }>()
  for (const lb of validLbs) nodeGeo.set(makeNodeKey('load_balancer', lb.id), { lat: lb.latitude!, lng: lb.longitude!, name: lb.name })
  for (const r of validRouters) nodeGeo.set(makeNodeKey('router', r.id), { lat: r.latitude!, lng: r.longitude!, name: r.name })
  for (const ap of validAps) nodeGeo.set(makeNodeKey('ap', ap.id), { lat: ap.latitude!, lng: ap.longitude!, name: ap.name })
  for (const c of validClients) nodeGeo.set(makeNodeKey('client', c.id), { lat: c.latitude!, lng: c.longitude!, name: c.full_name })

  const folders: string[] = []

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

  // 8. Enlaces (con Línea de Vista 3D, Perfil de Terreno embebido y 1.ª Zona de Fresnel 3D)
  if (options.includeLinks && filtered.links.length > 0) {
    const linkPlacemarks: string[] = []
    const fresnelPlacemarks: string[] = []
    const groundProfilePlacemarks: string[] = []

    for (const l of filtered.links as SnapshotLink[]) {
      const src = nodeGeo.get(makeNodeKey(l.source_type, l.source_id))
      const dst = nodeGeo.get(makeNodeKey(l.target_type, l.target_id))
      if (!src || !dst) continue
      const dist = haversineMeters([src.lat, src.lng], [dst.lat, dst.lng])
      const linkName = l.label?.trim() || `${src.name} → ${dst.name}`
      const rf = rfAnalyses?.get(l.id)

      if (rf) {
        const badgeColor = rfStatusColor(rf.status)
        const baseDesc = buildDescriptionHtml(
          `${LINK_KIND_LABEL[l.kind] || l.kind} · ${rfStatusLabel(rf.status)}`,
          badgeColor,
          [
            ['Origen (altura)', `${rf.sourceName} (${rf.sourceHeightM} m AGL · ${Math.round(rf.samples[0].groundElevM)} msnm)`],
            ['Destino (altura)', `${rf.targetName} (${rf.targetHeightM} m AGL · ${Math.round(rf.samples[rf.samples.length - 1].groundElevM)} msnm)`],
            ['Distancia', formatDistance(rf.distanceM)],
            ['Frecuencia', `${rf.freqMhz} MHz`],
            ['Despeje mínimo', `${rf.minClearanceM >= 0 ? '+' : ''}${rf.minClearanceM} m (${rf.minClearancePct}% 1ª Fresnel)`],
            ['Etiqueta', l.label],
          ],
        )
        const hasChartImg = Boolean(embeddedProfiles?.has(rf.profilePngFilename))
        const desc = hasChartImg
          ? `${baseDesc}<div style="margin-top:8px;"><img src="${escapeXml(rf.profilePngFilename)}" width="520" style="border-radius:6px;display:block;" alt="Perfil de terreno y Zona de Fresnel"/></div>`
          : baseDesc

        const ext = buildExtendedData({
          type: 'link',
          id: l.id,
          kind: l.kind,
          source_name: rf.sourceName,
          target_name: rf.targetName,
          source_height_m: rf.sourceHeightM,
          target_height_m: rf.targetHeightM,
          distance_m: Math.round(rf.distanceM),
          frequency_mhz: rf.freqMhz,
          los_status: rf.status,
          min_clearance_m: rf.minClearanceM,
          min_fresnel_pct: rf.minClearancePct,
        })

        // Línea de Vista 3D en altitud absoluta MSL (compensando curvatura terrestre)
        const losCoords = rf.samples.map((s) => coordStr(s.lat, s.lng, s.losMsl3dM)).join(' ')
        linkPlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(linkName)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#los_${rf.status}</styleUrl>\n` +
            ext +
            `      <LineString>\n` +
            `        <altitudeMode>absolute</altitudeMode>\n` +
            `        <coordinates>${losCoords}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )

        // Traza pegada al terreno para usar "Mostrar perfil de elevación" nativo en Google Earth Pro
        const groundCoords = rf.samples.map((s) => coordStr(s.lat, s.lng, 0)).join(' ')
        groundProfilePlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(`Terreno: ${linkName}`)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#ground_profile</styleUrl>\n` +
            `      <LineString>\n` +
            `        <tessellate>1</tessellate>\n` +
            `        <altitudeMode>clampToGround</altitudeMode>\n` +
            `        <coordinates>${groundCoords}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )

        // Envolvente vertical 3D de la 1.ª Zona de Fresnel
        if (options.includeFresnel3d && rf.samples.length >= 3) {
          const upper = rf.samples.map((s) => coordStr(s.lat, s.lng, s.fresnelHigh3dM))
          const lower = [...rf.samples].reverse().map((s) => coordStr(s.lat, s.lng, s.fresnelLow3dM))
          const ringCoords = [...upper, ...lower, upper[0]].join(' ')
          fresnelPlacemarks.push(
            `    <Placemark>\n` +
              `      <name>${escapeXml(`1ª Zona Fresnel: ${linkName}`)}</name>\n` +
              `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
              `      <styleUrl>#fresnel_${rf.status}</styleUrl>\n` +
              `      <Polygon>\n` +
              `        <altitudeMode>absolute</altitudeMode>\n` +
              `        <outerBoundaryIs><LinearRing><coordinates>${ringCoords}</coordinates></LinearRing></outerBoundaryIs>\n` +
              `      </Polygon>\n` +
              `    </Placemark>`,
          )
        }
      } else {
        const color = LINK_KIND_COLOR[l.kind] || '#38bdf8'
        const desc = buildDescriptionHtml(LINK_KIND_LABEL[l.kind] || l.kind, color, [
          ['Origen', src.name],
          ['Destino', dst.name],
          ['Distancia', formatDistance(dist)],
          ['Etiqueta', l.label],
        ])
        const ext = buildExtendedData({
          type: 'link',
          id: l.id,
          kind: l.kind,
          source_name: src.name,
          target_name: dst.name,
          distance_m: Math.round(dist),
        })
        linkPlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(linkName)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#link_${l.kind}</styleUrl>\n` +
            ext +
            `      <LineString>\n` +
            `        <tessellate>1</tessellate>\n` +
            `        <coordinates>${coordStr(src.lat, src.lng)} ${coordStr(dst.lat, dst.lng)}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )
      }
    }

    if (linkPlacemarks.length > 0) {
      const folderTitle = rfAnalyses && rfAnalyses.size > 0
        ? `Enlaces y Línea de Vista 3D (${linkPlacemarks.length})`
        : `Enlaces (${linkPlacemarks.length})`
      folders.push(`  <Folder>\n    <name>${folderTitle}</name>\n${linkPlacemarks.join('\n')}\n  </Folder>`)
    }
    if (fresnelPlacemarks.length > 0) {
      folders.push(`  <Folder>\n    <name>1ª Zona de Fresnel 3D (${fresnelPlacemarks.length})</name>\n${fresnelPlacemarks.join('\n')}\n  </Folder>`)
    }
    if (groundProfilePlacemarks.length > 0) {
      folders.push(
        `  <Folder>\n    <name>Trazas de terreno (Perfil Google Earth) (${groundProfilePlacemarks.length})</name>\n    <visibility>0</visibility>\n${groundProfilePlacemarks.join('\n')}\n  </Folder>`,
      )
    }
  }

  // Estilos KML para marcadores
  const iconStyles = ICON_SPECS.filter((spec) => !usedStyleIds || usedStyleIds.has(spec.styleId))
    .map(
      (spec) =>
        `  <Style id="${spec.styleId}">\n` +
        `    <IconStyle>\n` +
        `      <scale>${spec.scale}</scale>\n` +
        `      <Icon><href>${spec.filename}</href></Icon>\n` +
        `    </IconStyle>\n` +
        `    <LabelStyle><scale>${spec.kind === 'client' ? 0.72 : 0.88}</scale></LabelStyle>\n` +
        `  </Style>`,
    )
    .join('\n')

  // Estilos KML para enlaces
  const linkWidths: Record<LinkKind, number> = {
    ptp: 3.2,
    uplink: 3.0,
    fiber: 2.6,
    ethernet: 2.4,
    ap: 1.5,
  }
  const linkStyles = (Object.keys(LINK_KIND_COLOR) as LinkKind[])
    .map(
      (kind) =>
        `  <Style id="link_${kind}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(LINK_KIND_COLOR[kind], kind === 'ap' ? 0.65 : 0.92)}</color>\n` +
        `      <width>${linkWidths[kind]}</width>\n` +
        `    </LineStyle>\n` +
        `  </Style>`,
    )
    .join('\n')

  // Estilos KML para conos de cobertura RF
  const sectorColors: Record<'online' | 'degraded' | 'offline' | 'unknown', string> = {
    online: '#10b981',
    degraded: '#f59e0b',
    offline: '#ef4444',
    unknown: '#38bdf8',
  }
  const sectorStyles = (Object.entries(sectorColors) as [keyof typeof sectorColors, string][])
    .map(
      ([key, hex]) =>
        `  <Style id="sector_${key}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.8)}</color>\n` +
        `      <width>1.6</width>\n` +
        `    </LineStyle>\n` +
        `    <PolyStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.2)}</color>\n` +
        `    </PolyStyle>\n` +
        `  </Style>`,
    )
    .join('\n')

  // Estilos KML para Línea de Vista 3D y 1.ª Zona de Fresnel 3D
  const rfStyleColors: Record<'clear' | 'partial' | 'blocked', string> = {
    clear: '#10b981',
    partial: '#f59e0b',
    blocked: '#ef4444',
  }
  const rfStyles = (Object.entries(rfStyleColors) as [keyof typeof rfStyleColors, string][])
    .map(
      ([statusKey, hex]) =>
        `  <Style id="los_${statusKey}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.96)}</color>\n` +
        `      <width>${statusKey === 'blocked' ? 3.5 : 3.0}</width>\n` +
        `    </LineStyle>\n` +
        `  </Style>\n` +
        `  <Style id="fresnel_${statusKey}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.72)}</color>\n` +
        `      <width>1.2</width>\n` +
        `    </LineStyle>\n` +
        `    <PolyStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.24)}</color>\n` +
        `    </PolyStyle>\n` +
        `  </Style>`,
    )
    .join('\n') +
    `\n  <Style id="ground_profile">\n` +
    `    <LineStyle>\n` +
    `      <color>${hexToKmlColor('#38bdf8', 0.75)}</color>\n` +
    `      <width>2.0</width>\n` +
    `    </LineStyle>\n` +
    `  </Style>`

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<kml xmlns="http://www.opengis.net/kml/2.2">\n` +
    `<Document>\n` +
    `  <name>${escapeXml(docTitle)}</name>\n` +
    `  <description>${escapeXml(metaParts.join(' · '))}</description>\n` +
    `  <open>1</open>\n` +
    `${iconStyles}\n` +
    `${linkStyles}\n` +
    `${sectorStyles}\n` +
    `${rfStyles}\n` +
    `${folders.join('\n')}\n` +
    `</Document>\n` +
    `</kml>\n`
  )
}

// ── Empaquetador ZIP estándar (PKZIP con DEFLATE nativo o STORE de respaldo) ──
