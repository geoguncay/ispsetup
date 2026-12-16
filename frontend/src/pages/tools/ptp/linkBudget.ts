/**
 * Presupuesto de enlace punto a punto (radio): EIRP, pérdida en espacio libre, señal recibida,
 * margen de desvanecimiento por modulación (MCS), zona de Fresnel y curvatura terrestre.
 * Reusa las fórmulas de propagación de los mapas (rfPhysics).
 */
import { earthBulgeM, firstFresnelRadiusM, fsplDb } from '@/pages/maps/geo/rfPhysics'

export interface LinkInput {
  freqMhz: number
  distanceKm: number
  channelMhz: number
  streams: 1 | 2
  txPowerDbm: number
  /** Ganancia de la antena de cada extremo (dBi). */
  gainA: number
  gainB: number
  cableLossA: number
  cableLossB: number
  /** Otras pérdidas: lluvia, vegetación, desalineación. */
  otherLoss: number
  /** Margen de desvanecimiento mínimo exigido. */
  requiredMargin: number
  /** Altura de cada antena sobre el suelo (se asume terreno a la misma cota en ambos extremos). */
  heightA: number
  heightB: number
  /** Altura de un obstáculo (sobre el nivel de las bases) y su posición en el enlace (0–1). */
  obstacleHeight: number
  obstacleAt: number
  eirpLimit: number
}

export interface Mcs {
  id: string
  modulation: string
  /** Sensibilidad típica con canal de 20 MHz. */
  sensitivity20: number
  /** Tasa física por flujo con canal de 20 MHz (Mbps). */
  phy20: number
}

/** Sensibilidad y tasa típicas de radios 802.11n/ac en 5 GHz (varían por fabricante ±2 dB). */
export const MCS_TABLE: Mcs[] = [
  { id: 'MCS0', modulation: 'BPSK 1/2', sensitivity20: -96, phy20: 6.5 },
  { id: 'MCS1', modulation: 'QPSK 1/2', sensitivity20: -95, phy20: 13 },
  { id: 'MCS2', modulation: 'QPSK 3/4', sensitivity20: -92, phy20: 19.5 },
  { id: 'MCS3', modulation: '16QAM 1/2', sensitivity20: -90, phy20: 26 },
  { id: 'MCS4', modulation: '16QAM 3/4', sensitivity20: -86, phy20: 39 },
  { id: 'MCS5', modulation: '64QAM 2/3', sensitivity20: -83, phy20: 52 },
  { id: 'MCS6', modulation: '64QAM 3/4', sensitivity20: -77, phy20: 58.5 },
  { id: 'MCS7', modulation: '64QAM 5/6', sensitivity20: -74, phy20: 65 },
  { id: 'MCS8', modulation: '256QAM 3/4', sensitivity20: -69, phy20: 78 },
  { id: 'MCS9', modulation: '256QAM 5/6', sensitivity20: -65, phy20: 86.7 },
]

/** Factor de tasa física y penalización de sensibilidad (+3 dB de ruido por cada duplicación). */
export const CHANNEL_WIDTHS: Record<number, { rate: number; noisePenalty: number }> = {
  10: { rate: 0.5, noisePenalty: -3 },
  20: { rate: 1, noisePenalty: 0 },
  40: { rate: 2.077, noisePenalty: 3 },
  80: { rate: 4.5, noisePenalty: 6 },
}

/** Rendimiento real (TCP) respecto de la tasa física, típico en PtP con TDMA. */
export const MAC_EFFICIENCY = 0.6

export interface McsResult extends Mcs {
  sensitivity: number
  margin: number
  phy: number
  throughput: number
  ok: boolean
}

export interface LinkResult {
  eirp: number
  fspl: number
  rsl: number
  mcs: McsResult[]
  best: McsResult | null
  fresnelMid: number
  bulgeMid: number
  /** Despeje en el punto del obstáculo, como fracción del radio de la 1.ª zona de Fresnel. */
  clearanceRatio: number
  clearanceM: number
  fresnelAtObstacle: number
  /** Altura mínima (iguales ambos extremos) para dejar libre el 60 % de Fresnel sobre el obstáculo. */
  minEqualHeight: number
}

export function linkBudget(i: LinkInput): LinkResult {
  const distM = i.distanceKm * 1000
  const eirp = i.txPowerDbm + i.gainA - i.cableLossA
  const fspl = fsplDb(distM, i.freqMhz)
  const rsl = eirp - fspl - i.otherLoss + i.gainB - i.cableLossB
  const width = CHANNEL_WIDTHS[i.channelMhz] ?? CHANNEL_WIDTHS[20]

  const mcs = MCS_TABLE.map((m) => {
    const sensitivity = m.sensitivity20 + width.noisePenalty
    const margin = rsl - sensitivity
    const phy = m.phy20 * width.rate * i.streams
    return { ...m, sensitivity, margin, phy, throughput: phy * MAC_EFFICIENCY, ok: margin >= i.requiredMargin }
  })
  const best = [...mcs].reverse().find((m) => m.ok) ?? null

  const t = Math.min(Math.max(i.obstacleAt, 0.01), 0.99)
  const fresnelAtObstacle = firstFresnelRadiusM(distM, t, i.freqMhz)
  const bulgeAtObstacle = earthBulgeM(distM, t)
  // Línea de vista entre las antenas en el punto t, menos la curvatura y el obstáculo.
  const losHeight = i.heightA + (i.heightB - i.heightA) * t
  const clearanceM = losHeight - bulgeAtObstacle - i.obstacleHeight
  const clearanceRatio = fresnelAtObstacle > 0 ? clearanceM / fresnelAtObstacle : 1

  return {
    eirp, fspl, rsl, mcs, best,
    fresnelMid: firstFresnelRadiusM(distM, 0.5, i.freqMhz),
    bulgeMid: earthBulgeM(distM, 0.5),
    clearanceRatio,
    clearanceM,
    fresnelAtObstacle,
    minEqualHeight: Math.max(0, 0.6 * fresnelAtObstacle + bulgeAtObstacle + i.obstacleHeight),
  }
}

/** Distancia en km entre dos coordenadas (haversine). */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLng = (lng2 - lng1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(a))
}

/** Puntos (t, altura) del perfil para dibujar: línea de vista, Fresnel y curvatura. */
export function profilePoints(i: LinkInput, steps = 48) {
  const distM = i.distanceKm * 1000
  return Array.from({ length: steps + 1 }, (_, k) => {
    const t = k / steps
    const los = i.heightA + (i.heightB - i.heightA) * t
    const r = firstFresnelRadiusM(distM, t, i.freqMhz)
    return { t, los, upper: los + r, lower: los - r, lower60: los - 0.6 * r, ground: earthBulgeM(distM, t) }
  })
}
