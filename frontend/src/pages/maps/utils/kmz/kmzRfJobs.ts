/**
 * Trabajos de análisis RF (perfil de terreno) para los enlaces del KMZ.
 */
import { makeNodeKey } from '../../types'
import type { FilteredTopology } from '../filterSnapshot'
import { type RfLinkJob } from '../kmzRfProfile'
import type { KmzExportOptions } from './kmzTypes'
import { hasValidCoords } from './kmzXml'
import { isLinkEligibleForRfAnalysis } from './kmzStatus'

/** Recopila los trabajos de análisis RF (terreno / LoS / Fresnel) para los enlaces visibles elegibles. */
export function collectRfLinkJobs(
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
