/**
 * Capas base sin API Key (OpenStreetMap, Oscuro NOC sobre OSM, Satélite Esri y Relieve)
 * y geometría de conos sectoriales.
 */
import type { MapStyle } from '../types'

export interface TileLayerConfig {
  url: string
  attribution: string
  maxZoom: number
  overlayUrl?: string
  /** Aplica filtro CSS oscuro solo sobre la capa de tiles (sin API key externa). */
  darkTileFilter?: boolean
}

export const MAP_TILE_CONFIG: Record<MapStyle, TileLayerConfig> = {
  streets: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  },
  dark: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
    darkTileFilter: true,
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
    maxZoom: 19,
    overlayUrl:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  },
  topo: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
    maxZoom: 17,
  },
}

/**
 * Calcula los vértices [lat, lng] de un cono de cobertura sectorial (o círculo si beamwidth >= 355°).
 * `rotationDeg`: rumbo central en grados desde el norte (0 = N, 90 = E, 180 = S, 270 = O).
 */
export function sectorPolygonPoints(
  lat: number,
  lng: number,
  rotationDeg: number,
  beamwidthDeg: number,
  radiusMeters: number,
  steps = 24,
): [number, number][] {
  const R = 6378137 // radio ecuatorial en metros
  const latRad = (lat * Math.PI) / 180
  const lngRad = (lng * Math.PI) / 180
  const angularDist = radiusMeters / R

  const pointAt = (bearingDeg: number): [number, number] => {
    const brng = (bearingDeg * Math.PI) / 180
    const destLat = Math.asin(
      Math.sin(latRad) * Math.cos(angularDist) +
        Math.cos(latRad) * Math.sin(angularDist) * Math.cos(brng),
    )
    const destLng =
      lngRad +
      Math.atan2(
        Math.sin(brng) * Math.sin(angularDist) * Math.cos(latRad),
        Math.cos(angularDist) - Math.sin(latRad) * Math.sin(destLat),
      )
    return [(destLat * 180) / Math.PI, (destLng * 180) / Math.PI]
  }

  if (beamwidthDeg >= 355) {
    const circle: [number, number][] = []
    for (let i = 0; i <= 36; i++) {
      circle.push(pointAt((i * 360) / 36))
    }
    return circle
  }

  const start = rotationDeg - beamwidthDeg / 2
  const pts: [number, number][] = [[lat, lng]]
  for (let i = 0; i <= steps; i++) {
    pts.push(pointAt(start + (beamwidthDeg * i) / steps))
  }
  pts.push([lat, lng])
  return pts
}
