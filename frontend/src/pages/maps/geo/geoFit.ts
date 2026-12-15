/**
 * Utilidad de encuadre automático sobre un conjunto de coordenadas en Leaflet.
 */
import L from 'leaflet'

export function fitMapToPoints(
  map: L.Map,
  points: [number, number][],
  fallbackPoint: [number, number] | null | undefined,
  animate: boolean,
): void {
  const targetPoints = points.length > 0 ? points : fallbackPoint ? [fallbackPoint] : []
  if (targetPoints.length === 0) return

  map.invalidateSize({ animate: false })

  if (targetPoints.length === 1) {
    if (animate) {
      map.flyTo(targetPoints[0], 15, { duration: 0.65 })
    } else {
      map.setView(targetPoints[0], 15)
    }
    return
  }

  const bounds = L.latLngBounds(targetPoints)
  const opts: L.FitBoundsOptions = {
    paddingTopLeft: [56, 92],
    paddingBottomRight: [56, 68],
    maxZoom: 16,
  }
  if (animate) {
    map.flyToBounds(bounds, { ...opts, duration: 0.65 })
  } else {
    map.fitBounds(bounds, opts)
  }
}
