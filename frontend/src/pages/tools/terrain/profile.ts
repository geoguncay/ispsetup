/**
 * Perfil de terreno de un enlace: elevación real (Open-Meteo vía /map/elevation), curvatura
 * terrestre, línea de vista y 1.ª zona de Fresnel. Mismas fórmulas que el panel del mapa
 * (RfLinkProfileDock), con más muestras y el punto más crítico identificado.
 */
import { earthBulgeM, firstFresnelRadiusM } from '@/pages/maps/geo/rfPhysics'

export const SAMPLES = 120

export interface Endpoint {
  name: string
  lat: number
  lng: number
  /** Altura de la antena sobre el suelo (m). */
  height: number
}

export interface ProfilePoint {
  t: number
  distM: number
  ground: number
  /** Suelo + curvatura terrestre (k = 4/3): lo que «ve» el enlace. */
  terrain: number
  los: number
  r1: number
  /** Despeje como fracción del radio de Fresnel (≥ 0,6 es bueno, < 0 corta la línea de vista). */
  clearance: number
}

export interface Profile {
  pts: ProfilePoint[]
  distanceM: number
  startGround: number
  endGround: number
  startAnt: number
  endAnt: number
  tiltAB: number
  tiltBA: number
  minClearance: number
  worst: ProfilePoint | null
  /** Antenas a la misma altura (sobre su suelo) mínimas para despejar el 60 % en todo el trayecto. */
  minEqualHeight: number
}

const R = 6371008.8
const rad = (d: number) => (d * Math.PI) / 180

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** Rumbo inicial de a hacia b, en grados desde el norte. */
export function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat))
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng))
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

export function sampleCoords(a: Endpoint, b: Endpoint, samples = SAMPLES) {
  return Array.from({ length: samples }, (_, i) => {
    const t = i / (samples - 1)
    return { latitude: a.lat + (b.lat - a.lat) * t, longitude: a.lng + (b.lng - a.lng) * t }
  })
}

function profileWith(elevations: number[], distanceM: number, hA: number, hB: number, freqMhz: number) {
  const n = elevations.length
  const startGround = elevations[0]
  const endGround = elevations[n - 1]
  const startAnt = startGround + hA
  const endAnt = endGround + hB
  let minClearance = Infinity
  let worst: ProfilePoint | null = null
  const pts: ProfilePoint[] = elevations.map((ground, i) => {
    const t = i / (n - 1)
    const terrain = ground + earthBulgeM(distanceM, t)
    const los = startAnt + (endAnt - startAnt) * t
    const r1 = firstFresnelRadiusM(distanceM, t, freqMhz)
    const clearance = r1 > 0.05 ? (los - terrain) / r1 : 1
    const p = { t, distM: distanceM * t, ground, terrain, los, r1, clearance }
    if (i > 0 && i < n - 1 && r1 > 0.05 && clearance < minClearance) {
      minClearance = clearance
      worst = p
    }
    return p
  })
  return { pts, startGround, endGround, startAnt, endAnt, minClearance: Number.isFinite(minClearance) ? minClearance : 1, worst: worst as ProfilePoint | null }
}

export function buildProfile(elevations: number[], a: Endpoint, b: Endpoint, freqMhz: number): Profile {
  const distanceM = Math.max(1, haversineM(a, b))
  const base = profileWith(elevations, distanceM, a.height, b.height, freqMhz)
  const tiltAB = (Math.atan2(base.endAnt - base.startAnt, distanceM) * 180) / Math.PI

  // Búsqueda binaria de la altura igual en ambos extremos que despeja el 60 % (tope 300 m).
  let lo = 0
  let hi = 300
  if (profileWith(elevations, distanceM, hi, hi, freqMhz).minClearance < 0.6) {
    lo = hi
  } else {
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2
      if (profileWith(elevations, distanceM, mid, mid, freqMhz).minClearance >= 0.6) hi = mid
      else lo = mid
    }
    lo = hi
  }

  return { ...base, distanceM, tiltAB, tiltBA: -tiltAB, minEqualHeight: lo }
}

/**
 * Valores para la herramienta «Enlace PtP», que asume terreno plano: se toma como base el suelo
 * más bajo de los extremos y el punto más crítico como obstáculo.
 */
export function ptpHandoff(p: Profile, a: Endpoint, b: Endpoint, freqMhz: number) {
  const baseGround = Math.min(p.startGround, p.endGround)
  return {
    freqMhz,
    distanceKm: +(p.distanceM / 1000).toFixed(3),
    heightA: +(p.startAnt - baseGround).toFixed(1),
    heightB: +(p.endAnt - baseGround).toFixed(1),
    obstacleHeight: p.worst ? +Math.max(0, p.worst.ground - baseGround).toFixed(1) : 0,
    obstacleAt: p.worst ? +p.worst.t.toFixed(2) : 0.5,
    latA: String(a.lat), lngA: String(a.lng), latB: String(b.lat), lngB: String(b.lng),
  }
}
