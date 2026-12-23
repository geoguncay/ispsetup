/**
 * Construcción del documento KML completo.
 */
import { addSitesFolder, addLoadBalancersFolder, addRoutersFolder, addAccessPointFolders, addSectorsFolder, addClientsFolder } from './kmlPlacemarks'
import { addLinkFolders } from './kmlLinks'
import { buildIconStylesXml, buildLinkStylesXml, buildSectorStylesXml, buildRfStylesXml } from './kmlStyles'
import type { KmzExportInput } from './kmzTypes'
import { hasValidCoords, escapeXml } from './kmzXml'
import { makeNodeKey } from '../../types'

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


  addSitesFolder(folders, registerStyle, validSites)
  addLoadBalancersFolder(folders, registerStyle, validLbs)
  addRoutersFolder(folders, registerStyle, validRouters)
  addAccessPointFolders(folders, registerStyle, options, ptmpAps, ptpAps)
  addSectorsFolder(folders, options, ptmpAps)
  addClientsFolder(folders, registerStyle, validClients)
  addLinkFolders(folders, filtered, nodeGeo, rfAnalyses, embeddedProfiles, options)

  const iconStyles = buildIconStylesXml(usedStyleIds)
  const linkStyles = buildLinkStylesXml()
  const sectorStyles = buildSectorStylesXml()
  const rfStyles = buildRfStylesXml()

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