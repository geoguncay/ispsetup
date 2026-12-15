/**
 * Exportación geográfica a KMZ (KML 2.2 + iconos PNG embebidos en paquete ZIP estándar)
 * compatible con Google Earth Pro, Google Earth Web, Google My Maps y QGIS.
 */
import { sectorPolygonPoints } from '../geo/mapTiles'
import {
  formatBps,
  formatDistance,
  formatUptimeSeconds,
  haversineMeters,
  LINK_KIND_COLOR,
  LINK_KIND_LABEL,
  makeNodeKey,
  statusHex,
  statusLabel,
  type LinkKind,
  type SnapshotAccessPoint,
  type SnapshotClient,
  type SnapshotLink,
  type SnapshotLoadBalancer,
  type SnapshotRouter,
  type SnapshotSite,
} from '../types'
import type { FilteredTopology } from './filterSnapshot'
import {
  analyzeLinksTerrain,
  renderTerrainProfilePng,
  rfStatusColor,
  rfStatusLabel,
  type ElevationFetcher,
  type LinkRfAnalysis,
  type RfLinkJob,
} from './kmzRfProfile'

export type TerrainLosScope = 'ptp' | 'all_rf'

export interface KmzExportOptions {
  includeSectors: boolean
  includeLinks: boolean
  includeClients: boolean
  includeSites: boolean
  include3dTowers: boolean
  includeTerrainLos: boolean
  includeFresnel3d: boolean
  terrainLosScope: TerrainLosScope
  defaultApHeightM: number
  defaultClientHeightM: number
}

export interface KmzExportInput {
  title: string
  subtitle?: string
  companyName: string
  statsSummary?: string
  filtered: FilteredTopology
  sites: SnapshotSite[]
  options: KmzExportOptions
  /** Resultados RF ya calculados (usado internamente por `generateKmzBlob` o tests). */
  rfAnalyses?: Map<string, LinkRfAnalysis>
  /** Nombres de PNGs de perfil realmente embebidos en el ZIP. */
  embeddedProfiles?: Set<string>
  /** Permite inyectar un proveedor de elevación distinto en pruebas. */
  elevationFetcher?: ElevationFetcher
  /** Callback de progreso mientras se analizan elevaciones y gráficas de enlaces. */
  onProgress?: (stage: string) => void
}

export interface KmzExportCounts {
  sites: number
  loadBalancers: number
  routers: number
  aps: number
  ptpAps: number
  sectors: number
  clients: number
  links: number
  rfAnalyzedLinks: number
  totalPlacemarks: number
  skippedWithoutCoords: number
}

function hasValidCoords(lat: number | null | undefined, lng: number | null | undefined): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  )
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapeCdata(value: string): string {
  return value.replace(/]]>/g, ']]]]><![CDATA[>')
}

/** Convierte `#rrggbb` + alpha [0..1] al formato KML `aabbggrr`. */
export function hexToKmlColor(hex: string, alpha = 1): string {
  const clean = hex.replace('#', '').trim()
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6)
  const r = expanded.slice(0, 2)
  const g = expanded.slice(2, 4)
  const b = expanded.slice(4, 6)
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0')
  return `${a}${b}${g}${r}`.toLowerCase()
}

function clientStatusKey(c: SnapshotClient): 'online' | 'offline' | 'suspended' | 'unknown' {
  if (!c.active) return 'suspended'
  if (c.connection_online === true) return 'online'
  if (c.connection_online === false) return 'offline'
  return 'unknown'
}

function clientStatusColor(key: ReturnType<typeof clientStatusKey>): string {
  switch (key) {
    case 'online':
      return '#10b981'
    case 'offline':
      return '#ef4444'
    case 'suspended':
      return '#f59e0b'
    default:
      return '#64748b'
  }
}

function clientStatusText(key: ReturnType<typeof clientStatusKey>): string {
  switch (key) {
    case 'online':
      return 'En línea'
    case 'offline':
      return 'Fuera de línea'
    case 'suspended':
      return 'Suspendido'
    default:
      return 'Sin dato'
  }
}

function normalizeStatusKey(status?: string | null): 'online' | 'degraded' | 'offline' | 'unknown' {
  switch (status) {
    case 'online':
      return 'online'
    case 'degraded':
    case 'tunnel_down':
      return 'degraded'
    case 'offline':
    case 'no_internet':
      return 'offline'
    default:
      return 'unknown'
  }
}

function buildDescriptionHtml(badgeText: string, badgeColor: string, rows: [string, string | null | undefined][]): string {
  const validRows = rows.filter(([, val]) => val != null && String(val).trim() !== '')
  const trs = validRows
    .map(
      ([label, val]) =>
        `<tr><td style="padding:2px 8px 2px 0;color:#64748b;font-weight:600;white-space:nowrap;">${escapeXml(label)}</td><td style="padding:2px 0;color:#0f172a;">${escapeXml(String(val))}</td></tr>`,
    )
    .join('')
  return (
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;min-width:210px;">` +
    `<div style="margin-bottom:6px;"><span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${escapeXml(badgeColor)};color:#ffffff;font-weight:700;font-size:11px;">${escapeXml(badgeText)}</span></div>` +
    `<table style="border-collapse:collapse;">${trs}</table>` +
    `</div>`
  )
}

function buildExtendedData(fields: Record<string, string | number | boolean | null | undefined>): string {
  const items = Object.entries(fields)
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(
      ([k, v]) =>
        `      <Data name="${escapeXml(k)}"><value>${escapeXml(String(v))}</value></Data>`,
    )
  if (items.length === 0) return ''
  return `    <ExtendedData>\n${items.join('\n')}\n    </ExtendedData>\n`
}

function coordStr(lat: number, lng: number, altMeters = 0): string {
  const alt = Number.isFinite(altMeters) ? Math.round(altMeters * 10) / 10 : 0
  return `${lng.toFixed(6)},${lat.toFixed(6)},${alt}`
}

function isLinkEligibleForRfAnalysis(link: SnapshotLink, scope: TerrainLosScope): boolean {
  if (link.kind === 'ptp') return true
  if (scope === 'all_rf' && link.kind === 'ap') return true
  return false
}

/** Calcula qué elementos georreferenciados se incluirán en el KMZ. */
export function countKmzExportable(
  filtered: FilteredTopology,
  sites: SnapshotSite[],
  options: KmzExportOptions,
): KmzExportCounts {
  const validSites = options.includeSites ? sites.filter((s) => hasValidCoords(s.latitude, s.longitude)) : []
  const validLbs = filtered.loadBalancers.filter((lb) => hasValidCoords(lb.latitude, lb.longitude))
  const validRouters = filtered.routers.filter((r) => hasValidCoords(r.latitude, r.longitude))
  const validAps = filtered.accessPoints.filter((ap) => hasValidCoords(ap.latitude, ap.longitude))
  const ptmpAps = validAps.filter((ap) => !filtered.ptpApIds.has(ap.id))
  const ptpAps = validAps.filter((ap) => filtered.ptpApIds.has(ap.id))
  const validClients = options.includeClients
    ? filtered.clients.filter((c) => hasValidCoords(c.latitude, c.longitude))
    : []

  const coordMap = new Map<string, [number, number]>()
  for (const lb of validLbs) coordMap.set(makeNodeKey('load_balancer', lb.id), [lb.latitude!, lb.longitude!])
  for (const r of validRouters) coordMap.set(makeNodeKey('router', r.id), [r.latitude!, r.longitude!])
  for (const ap of validAps) coordMap.set(makeNodeKey('ap', ap.id), [ap.latitude!, ap.longitude!])
  for (const c of validClients) coordMap.set(makeNodeKey('client', c.id), [c.latitude!, c.longitude!])

  const validLinks = options.includeLinks
    ? filtered.links.filter(
        (l) =>
          coordMap.has(makeNodeKey(l.source_type, l.source_id)) &&
          coordMap.has(makeNodeKey(l.target_type, l.target_id)),
      )
    : []

  const rfAnalyzedLinks =
    options.includeLinks && options.includeTerrainLos
      ? validLinks.filter((l) => isLinkEligibleForRfAnalysis(l, options.terrainLosScope)).length
      : 0

  const sectors = options.includeSectors ? ptmpAps.length : 0

  const skippedWithoutCoords =
    (filtered.loadBalancers.length - validLbs.length) +
    (filtered.routers.length - validRouters.length) +
    (filtered.accessPoints.length - validAps.length) +
    (options.includeClients ? filtered.clients.length - validClients.length : 0)

  const totalPlacemarks =
    validSites.length +
    validLbs.length +
    validRouters.length +
    ptmpAps.length +
    ptpAps.length +
    sectors +
    validClients.length +
    validLinks.length

  return {
    sites: validSites.length,
    loadBalancers: validLbs.length,
    routers: validRouters.length,
    aps: ptmpAps.length,
    ptpAps: ptpAps.length,
    sectors,
    clients: validClients.length,
    links: validLinks.length,
    rfAnalyzedLinks,
    totalPlacemarks,
    skippedWithoutCoords,
  }
}

type IconKind = 'site' | 'lb' | 'router' | 'ap' | 'ptp' | 'client'

interface IconSpec {
  styleId: string
  filename: string
  kind: IconKind
  bgHex: string
  ringHex: string
  scale: number
}

const ICON_SPECS: IconSpec[] = [
  { styleId: 'site', filename: 'icons/site.png', kind: 'site', bgHex: '#0ea5e9', ringHex: '#e0f2fe', scale: 1.05 },

  { styleId: 'lb_online', filename: 'icons/lb_online.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#10b981', scale: 1.15 },
  { styleId: 'lb_degraded', filename: 'icons/lb_degraded.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#f59e0b', scale: 1.15 },
  { styleId: 'lb_offline', filename: 'icons/lb_offline.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#ef4444', scale: 1.15 },
  { styleId: 'lb_unknown', filename: 'icons/lb_unknown.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#94a3b8', scale: 1.15 },

  { styleId: 'router_online', filename: 'icons/router_online.png', kind: 'router', bgHex: '#2563eb', ringHex: '#10b981', scale: 1.15 },
  { styleId: 'router_degraded', filename: 'icons/router_degraded.png', kind: 'router', bgHex: '#2563eb', ringHex: '#f59e0b', scale: 1.15 },
  { styleId: 'router_offline', filename: 'icons/router_offline.png', kind: 'router', bgHex: '#2563eb', ringHex: '#ef4444', scale: 1.15 },
  { styleId: 'router_unknown', filename: 'icons/router_unknown.png', kind: 'router', bgHex: '#2563eb', ringHex: '#94a3b8', scale: 1.15 },

  { styleId: 'ap_online', filename: 'icons/ap_online.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#10b981', scale: 1.05 },
  { styleId: 'ap_degraded', filename: 'icons/ap_degraded.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#f59e0b', scale: 1.05 },
  { styleId: 'ap_offline', filename: 'icons/ap_offline.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#ef4444', scale: 1.05 },
  { styleId: 'ap_unknown', filename: 'icons/ap_unknown.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#94a3b8', scale: 1.05 },

  { styleId: 'ptp_online', filename: 'icons/ptp_online.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#10b981', scale: 1.05 },
  { styleId: 'ptp_degraded', filename: 'icons/ptp_degraded.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#f59e0b', scale: 1.05 },
  { styleId: 'ptp_offline', filename: 'icons/ptp_offline.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#ef4444', scale: 1.05 },
  { styleId: 'ptp_unknown', filename: 'icons/ptp_unknown.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#94a3b8', scale: 1.05 },

  { styleId: 'client_online', filename: 'icons/client_online.png', kind: 'client', bgHex: '#10b981', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_offline', filename: 'icons/client_offline.png', kind: 'client', bgHex: '#ef4444', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_suspended', filename: 'icons/client_suspended.png', kind: 'client', bgHex: '#f59e0b', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_unknown', filename: 'icons/client_unknown.png', kind: 'client', bgHex: '#64748b', ringHex: '#ffffff', scale: 0.78 },
]

/** Renderiza un icono PNG nítido (64x64) en canvas para incrustarlo dentro del KMZ. */
async function renderIconPng(spec: IconSpec): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const cx = size / 2
  const cy = size / 2
  const r = spec.kind === 'client' ? 18 : 24

  // Sombra suave
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 5
  ctx.shadowOffsetY = 2

  // Fondo del marcador
  ctx.beginPath()
  if (spec.kind === 'lb') {
    // Diamante / rombo para Balanceador
    ctx.moveTo(cx, cy - r - 2)
    ctx.lineTo(cx + r + 2, cy)
    ctx.lineTo(cx, cy + r + 2)
    ctx.lineTo(cx - r - 2, cy)
    ctx.closePath()
  } else if (spec.kind === 'router') {
    // Cuadrado redondeado para Router
    const left = cx - r
    const top = cy - r
    const w = r * 2
    const rad = 10
    ctx.moveTo(left + rad, top)
    ctx.arcTo(left + w, top, left + w, top + w, rad)
    ctx.arcTo(left + w, top + w, left, top + w, rad)
    ctx.arcTo(left, top + w, left, top, rad)
    ctx.arcTo(left, top, left + w, top, rad)
    ctx.closePath()
  } else {
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
  }
  ctx.fillStyle = spec.bgHex
  ctx.fill()
  ctx.restore()

  // Borde de estado
  ctx.lineWidth = spec.kind === 'client' ? 4 : 5
  ctx.strokeStyle = spec.ringHex
  ctx.stroke()

  // Glifo interior en blanco
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = 3
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (spec.kind === 'site') {
    // Torre de telecomunicaciones
    ctx.beginPath()
    ctx.moveTo(cx, cy - 13)
    ctx.lineTo(cx - 8, cy + 12)
    ctx.moveTo(cx, cy - 13)
    ctx.lineTo(cx + 8, cy + 12)
    ctx.moveTo(cx - 5, cy + 3)
    ctx.lineTo(cx + 5, cy + 3)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy - 13, 3, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'lb') {
    // Líneas convergentes de balanceo
    ctx.beginPath()
    ctx.moveTo(cx - 10, cy - 6)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx - 10, cy + 6)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + 11, cy)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx + 11, cy, 3, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'router') {
    // Chasis de router + 2 antenas
    ctx.strokeRect(cx - 12, cy - 2, 24, 12)
    ctx.beginPath()
    ctx.moveTo(cx - 6, cy - 2)
    ctx.lineTo(cx - 8, cy - 12)
    ctx.moveTo(cx + 6, cy - 2)
    ctx.lineTo(cx + 8, cy - 12)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx - 6, cy + 4, 2, 0, Math.PI * 2)
    ctx.arc(cx, cy + 4, 2, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'ap') {
    // Ondas RF sectoriales
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 3.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 9, -Math.PI * 0.8, -Math.PI * 0.2)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 15, -Math.PI * 0.8, -Math.PI * 0.2)
    ctx.stroke()
  } else if (spec.kind === 'ptp') {
    // Enlace direccional PtP
    ctx.beginPath()
    ctx.moveTo(cx - 11, cy)
    ctx.lineTo(cx + 11, cy)
    ctx.moveTo(cx + 5, cy - 6)
    ctx.lineTo(cx + 11, cy)
    ctx.lineTo(cx + 5, cy + 6)
    ctx.moveTo(cx - 5, cy - 6)
    ctx.lineTo(cx - 11, cy)
    ctx.lineTo(cx - 5, cy + 6)
    ctx.stroke()
  } else {
    // Punto interior del cliente
    ctx.beginPath()
    ctx.arc(cx, cy, 5, 0, Math.PI * 2)
    ctx.fill()
  }

  return new Promise<Uint8Array | null>((resolve) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        resolve(null)
        return
      }
      resolve(new Uint8Array(await blob.arrayBuffer()))
    }, 'image/png')
  })
}

/** Recopila los trabajos de análisis RF (terreno / LoS / Fresnel) para los enlaces visibles elegibles. */
function collectRfLinkJobs(
  filtered: FilteredTopology,
  options: KmzExportOptions,
): RfLinkJob[] {
  if (!options.includeLinks || !options.includeTerrainLos) return []

  const nodeGeo = new Map<
    string,
    { lat: number; lng: number; name: string; heightM: number; freqMhz: number | null }
  >()
  for (const lb of filtered.loadBalancers) {
    if (hasValidCoords(lb.latitude, lb.longitude)) {
      nodeGeo.set(makeNodeKey('load_balancer', lb.id), {
        lat: lb.latitude!,
        lng: lb.longitude!,
        name: lb.name,
        heightM: options.defaultApHeightM,
        freqMhz: null,
      })
    }
  }
  for (const r of filtered.routers) {
    if (hasValidCoords(r.latitude, r.longitude)) {
      nodeGeo.set(makeNodeKey('router', r.id), {
        lat: r.latitude!,
        lng: r.longitude!,
        name: r.name,
        heightM: options.defaultApHeightM,
        freqMhz: null,
      })
    }
  }
  for (const ap of filtered.accessPoints) {
    if (hasValidCoords(ap.latitude, ap.longitude)) {
      nodeGeo.set(makeNodeKey('ap', ap.id), {
        lat: ap.latitude!,
        lng: ap.longitude!,
        name: ap.name,
        heightM: ap.antenna_height_m ?? options.defaultApHeightM,
        freqMhz: ap.frequency_mhz ?? null,
      })
    }
  }
  if (options.includeClients) {
    for (const c of filtered.clients) {
      if (hasValidCoords(c.latitude, c.longitude)) {
        nodeGeo.set(makeNodeKey('client', c.id), {
          lat: c.latitude!,
          lng: c.longitude!,
          name: c.full_name,
          heightM: options.defaultClientHeightM,
          freqMhz: null,
        })
      }
    }
  }

  const jobs: RfLinkJob[] = []
  for (const l of filtered.links) {
    if (!isLinkEligibleForRfAnalysis(l, options.terrainLosScope)) continue
    const src = nodeGeo.get(makeNodeKey(l.source_type, l.source_id))
    const dst = nodeGeo.get(makeNodeKey(l.target_type, l.target_id))
    if (!src || !dst) continue
    jobs.push({
      linkId: l.id,
      kind: l.kind,
      label: l.label,
      sourceName: src.name,
      targetName: dst.name,
      sourceLat: src.lat,
      sourceLng: src.lng,
      targetLat: dst.lat,
      targetLng: dst.lng,
      sourceHeightM: src.heightM,
      targetHeightM: dst.heightM,
      freqMhz: src.freqMhz || dst.freqMhz || 5500,
    })
  }
  return jobs
}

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

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function deflateRaw(data: Uint8Array): Promise<{ compressed: Uint8Array; method: number }> {
  if (typeof CompressionStream === 'undefined') {
    return { compressed: data, method: 0 }
  }
  try {
    const stream = new CompressionStream('deflate-raw')
    const writer = stream.writable.getWriter()
    const payload = new Uint8Array(data.byteLength)
    payload.set(data)
    const writePromise = writer.write(payload).then(() => writer.close())
    const compressedBuf = await new Response(stream.readable).arrayBuffer()
    await writePromise
    const compressed = new Uint8Array(compressedBuf)
    if (compressed.length < data.length) {
      return { compressed, method: 8 }
    }
    return { compressed: data, method: 0 }
  } catch {
    return { compressed: data, method: 0 }
  }
}

function dosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear())
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { dosTime, dosDate }
}

export async function buildZipBlob(entries: { name: string; data: Uint8Array }[], mimeType: string): Promise<Blob> {
  const encoder = new TextEncoder()
  const now = new Date()
  const { dosTime, dosDate } = dosDateTime(now)

  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const crc = crc32(entry.data)
    const { compressed, method } = await deflateRaw(entry.data)

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed: 2.0
    lv.setUint16(6, 0x0800, true) // UTF-8 filename flag
    lv.setUint16(8, method, true)
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, entry.data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    localHeader.set(nameBytes, 30)

    localParts.push(localHeader, compressed)

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true) // version made by
    cv.setUint16(6, 20, true) // version needed
    cv.setUint16(8, 0x0800, true) // UTF-8 flag
    cv.setUint16(10, method, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, entry.data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    centralHeader.set(nameBytes, 46)

    centralParts.push(centralHeader)
    offset += localHeader.length + compressed.length
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0)

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  const totalLen = offset + centralSize + eocd.length
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of localParts) {
    out.set(part, pos)
    pos += part.length
  }
  for (const part of centralParts) {
    out.set(part, pos)
    pos += part.length
  }
  out.set(eocd, pos)

  return new Blob([out], { type: mimeType })
}

/** Genera el Blob `.kmz` (ZIP con `doc.kml`, iconos PNG y gráficas de perfil de terreno embebidas). */
export async function generateKmzBlob(input: KmzExportInput): Promise<Blob> {
  let rfAnalyses = input.rfAnalyses
  const embeddedProfiles = new Set<string>(input.embeddedProfiles ?? [])
  const profileEntries: { name: string; data: Uint8Array }[] = []

  if (!rfAnalyses && input.options.includeLinks && input.options.includeTerrainLos) {
    const jobs = collectRfLinkJobs(input.filtered, input.options)
    if (jobs.length > 0) {
      input.onProgress?.(`Consultando relieve de ${jobs.length} enlace(s)...`)
      rfAnalyses = await analyzeLinksTerrain(jobs, input.elevationFetcher, (done, total) => {
        input.onProgress?.(`Analizando terreno y LoS (${done}/${total})...`)
      })
    }
  }

  if (rfAnalyses && rfAnalyses.size > 0) {
    input.onProgress?.(`Renderizando ${rfAnalyses.size} gráfica(s) de perfil RF...`)
    for (const analysis of rfAnalyses.values()) {
      const png = await renderTerrainProfilePng(analysis)
      if (png) {
        embeddedProfiles.add(analysis.profilePngFilename)
        profileEntries.push({ name: analysis.profilePngFilename, data: png })
      }
    }
  }

  input.onProgress?.('Empaquetando archivo KMZ...')
  const usedStyleIds = new Set<string>()
  const kmlText = buildKmlDocument({ ...input, rfAnalyses, embeddedProfiles }, usedStyleIds)
  const entries: { name: string; data: Uint8Array }[] = [
    { name: 'doc.kml', data: new TextEncoder().encode(kmlText) },
    ...profileEntries,
  ]

  const neededIcons = ICON_SPECS.filter((spec) => usedStyleIds.has(spec.styleId))
  const rendered = await Promise.all(
    neededIcons.map(async (spec) => ({
      name: spec.filename,
      data: await renderIconPng(spec),
    })),
  )
  for (const icon of rendered) {
    if (icon.data) {
      entries.push({ name: icon.name, data: icon.data })
    }
  }

  return buildZipBlob(entries, 'application/vnd.google-earth.kmz')
}
