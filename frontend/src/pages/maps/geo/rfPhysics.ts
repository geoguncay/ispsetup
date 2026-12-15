/**
 * Cálculos de propagación RF, Zona de Fresnel, elevación y colorimetría Weak → Strong.
 */

const EARTH_RADIUS_M = 6378137
const EFFECTIVE_EARTH_RADIUS_M = EARTH_RADIUS_M * (4 / 3) // k = 4/3 refracción atmosférica estándar

/** Punto destino [lat, lng] a partir de origen, rumbo (grados desde N) y distancia (metros). */
export function destinationPoint(
  lat: number,
  lng: number,
  bearingDeg: number,
  distanceMeters: number,
): [number, number] {
  const latRad = (lat * Math.PI) / 180
  const lngRad = (lng * Math.PI) / 180
  const brng = (bearingDeg * Math.PI) / 180
  const ang = distanceMeters / EARTH_RADIUS_M

  const destLat = Math.asin(
    Math.sin(latRad) * Math.cos(ang) + Math.cos(latRad) * Math.sin(ang) * Math.cos(brng),
  )
  const destLng =
    lngRad +
    Math.atan2(
      Math.sin(brng) * Math.sin(ang) * Math.cos(latRad),
      Math.cos(ang) - Math.sin(latRad) * Math.sin(destLat),
    )
  return [(destLat * 180) / Math.PI, (destLng * 180) / Math.PI]
}

/** Pérdida en espacio libre (FSPL) en dB. */
export function fsplDb(distanceMeters: number, freqMhz: number): number {
  const dKm = Math.max(0.01, distanceMeters / 1000)
  const f = Math.max(100, freqMhz)
  return 32.45 + 20 * Math.log10(f) + 20 * Math.log10(dKm)
}

/** Radio de la 1.ª Zona de Fresnel (metros) en una fracción t ∈ [0, 1] del enlace. */
export function firstFresnelRadiusM(totalDistMeters: number, t: number, freqMhz: number): number {
  if (t <= 0 || t >= 1 || totalDistMeters <= 0) return 0
  const d1Km = (totalDistMeters * t) / 1000
  const d2Km = (totalDistMeters * (1 - t)) / 1000
  const dKm = totalDistMeters / 1000
  const fGhz = Math.max(0.1, freqMhz / 1000)
  return 17.32 * Math.sqrt((d1Km * d2Km) / (fGhz * dKm))
}

/** Abombamiento por curvatura terrestre efectiva (k=4/3) en metros en la fracción t ∈ [0, 1]. */
export function earthBulgeM(totalDistMeters: number, t: number): number {
  const d1 = totalDistMeters * t
  const d2 = totalDistMeters * (1 - t)
  return (d1 * d2) / (2 * EFFECTIVE_EARTH_RADIUS_M)
}

/** Capacidad estimada en Mbps según ancho de canal, SNR y despeje Fresnel. */
export function estimateLinkCapacityMbps(
  signalDbm: number,
  noiseFloorDbm: number,
  channelWidthMhz: number,
  clearanceRatio: number,
): { mbps: number; modulation: '1X' | '2X' | '4X' | '6X' | '8X'; ratio: number } {
  const snr = signalDbm - noiseFloorDbm
  // Penalización progresiva si el terreno invade el 60% de la 1.ª zona de Fresnel
  const obstructionPenalty = clearanceRatio < 0 ? 18 : clearanceRatio < 0.6 ? (0.6 - clearanceRatio) * 16 : 0
  const effectiveSnr = Math.max(0, snr - obstructionPenalty)

  let spectralEff: number
  let modulation: '1X' | '2X' | '4X' | '6X' | '8X'
  if (effectiveSnr >= 32) {
    spectralEff = 5.4
    modulation = '8X'
  } else if (effectiveSnr >= 26) {
    spectralEff = 4.2
    modulation = '6X'
  } else if (effectiveSnr >= 20) {
    spectralEff = 3.1
    modulation = '4X'
  } else if (effectiveSnr >= 13) {
    spectralEff = 1.9
    modulation = '2X'
  } else if (effectiveSnr >= 6) {
    spectralEff = 0.9
    modulation = '1X'
  } else {
    spectralEff = 0.2
    modulation = '1X'
  }

  const maxCap = channelWidthMhz * 6.0
  const mbps = Math.max(1, Math.min(maxCap, Math.round(channelWidthMhz * spectralEff)))
  return { mbps, modulation, ratio: Math.min(1, mbps / Math.max(1, maxCap)) }
}

/**
 * Mapea señal dBm a RGBA [r, g, b, a]:
 * - Por defecto (UISP): Weak (-86 dBm cyan) → green → yellow → orange → Strong (-50 dBm rojo cálido).
 * - Si `invertPalette = true`: Weak (rojo cálido) → orange → yellow → green → Strong (cyan).
 */
export function signalToHeatmapRgba(
  dbm: number,
  minDbm = -88,
  maxDbm = -52,
  invertPalette = false,
): [number, number, number, number] {
  if (dbm < minDbm) return [0, 0, 0, 0]
  const t = Math.max(0, Math.min(1, (dbm - minDbm) / (maxDbm - minDbm)))
  const colorT = invertPalette ? 1 - t : t

  // Paradas de color fieles a la leyenda Weak → Strong
  const stops: [number, [number, number, number]][] = [
    [0.0, [34, 211, 238]], // Cyan
    [0.25, [34, 197, 94]], // Green
    [0.52, [202, 138, 4]], // Amber / Yellow-Gold
    [0.76, [194, 65, 12]], // Orange-Rust
    [1.0, [153, 27, 27]],  // Deep Red
  ]

  let c0 = stops[0][1]
  let c1 = stops[stops.length - 1][1]
  let local = 0
  for (let i = 0; i < stops.length - 1; i++) {
    if (colorT >= stops[i][0] && colorT <= stops[i + 1][0]) {
      c0 = stops[i][1]
      c1 = stops[i + 1][1]
      local = (colorT - stops[i][0]) / (stops[i + 1][0] - stops[i][0])
      break
    }
  }

  const r = Math.round(c0[0] + (c1[0] - c0[0]) * local)
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * local)
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * local)
  // Desvanecimiento suave en el borde más débil
  const alpha = t < 0.08 ? Math.round((t / 0.08) * 165) : Math.round(165 + t * 40)
  return [r, g, b, alpha]
}

/** Calcula la diferencia angular mínima con signo en [-180, 180]. */
export function signedAngleDiff(a: number, b: number): number {
  let d = ((a - b + 540) % 360) - 180
  if (d < -180) d += 360
  return d
}
