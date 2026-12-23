/**
 * Conteo de elementos exportables a KMZ.
 */
import { makeNodeKey, type SnapshotSite } from '../../types'
import type { FilteredTopology } from '../filterSnapshot'
import type { KmzExportOptions, KmzExportCounts } from './kmzTypes'
import { hasValidCoords } from './kmzXml'
import { isLinkEligibleForRfAnalysis } from './kmzStatus'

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
