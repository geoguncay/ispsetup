/**
 * Análisis RF de perfil de terreno, Línea de Vista (LoS) 3D y 1.ª Zona de Fresnel
 * + renderizado de gráficas PNG embebidas para exportación KMZ (Google Earth Pro / QGIS).
 */
import api from '@/services/api'
import { earthBulgeM, firstFresnelRadiusM } from '../geo/rfPhysics'
import { formatDistance, haversineMeters } from '../types'

export const KMZ_RF_SAMPLES = 36
const ELEVATION_CHUNK_MAX_POINTS = 360

export interface RfLinkJob {
  linkId: string
  kind: string
  label: string | null
  sourceName: string
  targetName: string
  sourceLat: number
  sourceLng: number
  targetLat: number
  targetLng: number
  sourceHeightM: number
  targetHeightM: number
  freqMhz: number
}

export interface LinkRfSample {
  t: number
  lat: number
  lng: number
  distM: number
  groundElevM: number
  bulgeM: number
  terrainTotalM: number
  losElevM: number
  /** Altitud MSL en 3D (compensando la curvatura terrestre ya presente en el globo 3D). */
  losMsl3dM: number
  fresnelRadiusM: number
  fresnelLow3dM: number
  fresnelHigh3dM: number
  clearanceM: number
  clearanceRatio: number
}

export type RfLosStatus = 'clear' | 'partial' | 'blocked'

export interface LinkRfAnalysis {
  linkId: string
  kind: string
  label: string | null
  sourceName: string
  targetName: string
  sourceHeightM: number
  targetHeightM: number
  distanceM: number
  freqMhz: number
  samples: LinkRfSample[]
  status: RfLosStatus
  minClearancePct: number
  minClearanceM: number
  worstSample: LinkRfSample | null
  profilePngFilename: string
}

export type ElevationFetcher = (points: { latitude: number; longitude: number }[]) => Promise<number[]>

export async function fetchElevationsFromApi(
  points: { latitude: number; longitude: number }[],
): Promise<number[]> {
  const { data } = await api.post<{ elevations: number[] }>('/map/elevation', { points })
  return data.elevations
}

export function rfStatusColor(status: RfLosStatus): string {
  switch (status) {
    case 'clear':
      return '#10b981'
    case 'partial':
      return '#f59e0b'
    case 'blocked':
      return '#ef4444'
  }
}

export function rfStatusLabel(status: RfLosStatus): string {
  switch (status) {
    case 'clear':
      return 'LoS despejada'
    case 'partial':
      return 'Fresnel parcial (<60%)'
    case 'blocked':
      return 'LoS obstruida'
  }
}

/**
 * Consulta elevaciones en lotes hacia `/api/map/elevation` y calcula el perfil de terreno,
 * Línea de Vista 3D y despeje de 1.ª Zona de Fresnel para cada enlace RF.
 */
export async function analyzeLinksTerrain(
  jobs: RfLinkJob[],
  fetcher: ElevationFetcher = fetchElevationsFromApi,
  onProgress?: (completedLinks: number, totalLinks: number) => void,
): Promise<Map<string, LinkRfAnalysis>> {
  const results = new Map<string, LinkRfAnalysis>()
  if (jobs.length === 0) return results

  const linksPerChunk = Math.max(1, Math.floor(ELEVATION_CHUNK_MAX_POINTS / KMZ_RF_SAMPLES))
  let doneLinks = 0

  for (let start = 0; start < jobs.length; start += linksPerChunk) {
    const chunkJobs = jobs.slice(start, start + linksPerChunk)
    const allPoints: { latitude: number; longitude: number }[] = []

    for (const job of chunkJobs) {
      for (let i = 0; i < KMZ_RF_SAMPLES; i++) {
        const t = i / (KMZ_RF_SAMPLES - 1)
        allPoints.push({
          latitude: job.sourceLat + (job.targetLat - job.sourceLat) * t,
          longitude: job.sourceLng + (job.targetLng - job.sourceLng) * t,
        })
      }
    }

    const elevations = await fetcher(allPoints)
    if (elevations.length !== allPoints.length || elevations.some((elevation) => !Number.isFinite(elevation))) {
      throw new Error('La respuesta de elevación no contiene datos válidos para todos los puntos.')
    }

    for (let j = 0; j < chunkJobs.length; j++) {
      const job = chunkJobs[j]
      const baseIdx = j * KMZ_RF_SAMPLES
      const linkElevs = elevations.slice(baseIdx, baseIdx + KMZ_RF_SAMPLES)

      const distanceM = Math.max(1, haversineMeters([job.sourceLat, job.sourceLng], [job.targetLat, job.targetLng]))
      const losA = linkElevs[0] + job.sourceHeightM
      const losB = linkElevs[KMZ_RF_SAMPLES - 1] + job.targetHeightM

      const samples: LinkRfSample[] = []
      let minRatio = Infinity
      let minClearanceM = Infinity
      let worstSample: LinkRfSample | null = null

      for (let i = 0; i < KMZ_RF_SAMPLES; i++) {
        const t = i / (KMZ_RF_SAMPLES - 1)
        const lat = job.sourceLat + (job.targetLat - job.sourceLat) * t
        const lng = job.sourceLng + (job.targetLng - job.sourceLng) * t
        const groundElevM = linkElevs[i]
        const bulgeM = earthBulgeM(distanceM, t)
        const terrainTotalM = groundElevM + bulgeM
        const losElevM = losA + (losB - losA) * t
        const losMsl3dM = losElevM - bulgeM
        const fresnelRadiusM = firstFresnelRadiusM(distanceM, t, job.freqMhz)
        const clearanceM = losElevM - terrainTotalM
        const clearanceRatio = fresnelRadiusM > 0.1 ? clearanceM / fresnelRadiusM : 1

        const sample: LinkRfSample = {
          t,
          lat,
          lng,
          distM: distanceM * t,
          groundElevM,
          bulgeM,
          terrainTotalM,
          losElevM,
          losMsl3dM,
          fresnelRadiusM,
          fresnelLow3dM: losMsl3dM - fresnelRadiusM,
          fresnelHigh3dM: losMsl3dM + fresnelRadiusM,
          clearanceM,
          clearanceRatio,
        }
        samples.push(sample)

        if (i > 0 && i < KMZ_RF_SAMPLES - 1 && fresnelRadiusM > 0.1) {
          if (clearanceRatio < minRatio) {
            minRatio = clearanceRatio
            worstSample = sample
          }
          if (clearanceM < minClearanceM) {
            minClearanceM = clearanceM
          }
        }
      }

      if (!Number.isFinite(minRatio)) minRatio = 1
      if (!Number.isFinite(minClearanceM)) minClearanceM = Math.min(job.sourceHeightM, job.targetHeightM)

      const minClearancePct = Math.round(minRatio * 100)
      const status: RfLosStatus =
        minClearanceM < 0 ? 'blocked' : minClearancePct < 60 ? 'partial' : 'clear'

      results.set(job.linkId, {
        linkId: job.linkId,
        kind: job.kind,
        label: job.label,
        sourceName: job.sourceName,
        targetName: job.targetName,
        sourceHeightM: job.sourceHeightM,
        targetHeightM: job.targetHeightM,
        distanceM,
        freqMhz: job.freqMhz,
        samples,
        status,
        minClearancePct,
        minClearanceM: Math.round(minClearanceM * 10) / 10,
        worstSample,
        profilePngFilename: `profiles/link_${start + j}.png`,
      })
    }

    doneLinks += chunkJobs.length
    onProgress?.(doneLinks, jobs.length)
  }

  return results
}

/** Renderiza una gráfica PNG nítida del perfil de terreno + LoS + 1.ª Zona de Fresnel para incrustar en el KMZ. */
export async function renderTerrainProfilePng(analysis: LinkRfAnalysis): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null
  const W = 620
  const H = 260
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const statusColor = rfStatusColor(analysis.status)
  const samples = analysis.samples

  // Fondo NOC oscuro
  ctx.fillStyle = '#0b1220'
  ctx.fillRect(0, 0, W, H)

  // Encabezado
  ctx.fillStyle = '#111c32'
  ctx.fillRect(0, 0, W, 38)
  ctx.strokeStyle = '#1e293b'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, 38.5)
  ctx.lineTo(W, 38.5)
  ctx.stroke()

  ctx.fillStyle = '#f1f5f9'
  ctx.font = 'bold 13px Arial, Helvetica, sans-serif'
  const headerTitle = `${analysis.sourceName}  ↔  ${analysis.targetName}`
  ctx.fillText(headerTitle.length > 46 ? `${headerTitle.slice(0, 45)}…` : headerTitle, 14, 17)

  ctx.fillStyle = '#94a3b8'
  ctx.font = '11px Arial, Helvetica, sans-serif'
  ctx.fillText(
    `${formatDistance(analysis.distanceM)} · ${(analysis.freqMhz / 1000).toFixed(2)} GHz · Torres: ${analysis.sourceHeightM}m / ${analysis.targetHeightM}m`,
    14,
    31,
  )

  // Insignia de veredicto
  const badgeText = `${rfStatusLabel(analysis.status)} (${analysis.minClearancePct >= 0 ? '+' : ''}${analysis.minClearancePct}% F1)`
  ctx.font = 'bold 11px Arial, Helvetica, sans-serif'
  const badgeW = ctx.measureText(badgeText).width + 16
  const bx = W - badgeW - 12
  ctx.fillStyle = `${statusColor}28`
  ctx.strokeStyle = statusColor
  ctx.lineWidth = 1.2
  ctx.beginPath()
  ctx.roundRect(bx, 9, badgeW, 20, 10)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = statusColor
  ctx.fillText(badgeText, bx + 8, 23)

  // Área de gráfica
  const padL = 52
  const padR = 18
  const padT = 50
  const padB = 42
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  let minY = Infinity
  let maxY = -Infinity
  for (const s of samples) {
    minY = Math.min(minY, s.terrainTotalM, s.losElevM - s.fresnelRadiusM)
    maxY = Math.max(maxY, s.terrainTotalM, s.losElevM + s.fresnelRadiusM)
  }
  const spanY = Math.max(20, maxY - minY)
  minY -= spanY * 0.1
  maxY += spanY * 0.12

  const xOf = (t: number) => padL + t * plotW
  const yOf = (elev: number) => padT + (1 - (elev - minY) / (maxY - minY)) * plotH

  // Cuadrícula horizontal (msnm)
  ctx.strokeStyle = '#1e293b'
  ctx.lineWidth = 1
  ctx.fillStyle = '#64748b'
  ctx.font = '10px monospace'
  const yTicks = 4
  for (let i = 0; i <= yTicks; i++) {
    const val = minY + ((maxY - minY) * i) / yTicks
    const y = yOf(val)
    ctx.beginPath()
    ctx.moveTo(padL, y)
    ctx.lineTo(W - padR, y)
    ctx.stroke()
    ctx.textAlign = 'right'
    ctx.fillText(`${Math.round(val)}m`, padL - 6, y + 3)
  }
  ctx.textAlign = 'left'

  // 1.ª Zona de Fresnel (100% relleno suave)
  ctx.beginPath()
  samples.forEach((s, i) => {
    const x = xOf(s.t)
    const y = yOf(s.losElevM + s.fresnelRadiusM)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]
    ctx.lineTo(xOf(s.t), yOf(s.losElevM - s.fresnelRadiusM))
  }
  ctx.closePath()
  ctx.fillStyle = `${statusColor}22`
  ctx.fill()

  // Borde 60% Fresnel (punteado)
  ctx.save()
  ctx.setLineDash([4, 4])
  ctx.strokeStyle = `${statusColor}aa`
  ctx.lineWidth = 1
  ctx.beginPath()
  samples.forEach((s, i) => {
    const x = xOf(s.t)
    const y = yOf(s.losElevM - s.fresnelRadiusM * 0.6)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.stroke()
  ctx.restore()

  // Terreno + curvatura terrestre (polígono relleno)
  const terrainGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH)
  terrainGrad.addColorStop(0, '#334155cc')
  terrainGrad.addColorStop(1, '#0f172aee')
  ctx.beginPath()
  ctx.moveTo(xOf(0), padT + plotH)
  for (const s of samples) {
    ctx.lineTo(xOf(s.t), yOf(s.terrainTotalM))
  }
  ctx.lineTo(xOf(1), padT + plotH)
  ctx.closePath()
  ctx.fillStyle = terrainGrad
  ctx.fill()

  // Perfil de cresta del terreno
  ctx.strokeStyle = '#94a3b8'
  ctx.lineWidth = 1.6
  ctx.beginPath()
  samples.forEach((s, i) => {
    const x = xOf(s.t)
    const y = yOf(s.terrainTotalM)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.stroke()

  // Línea de Vista (LoS) directa
  ctx.strokeStyle = statusColor
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.moveTo(xOf(0), yOf(samples[0].losElevM))
  ctx.lineTo(xOf(1), yOf(samples[samples.length - 1].losElevM))
  ctx.stroke()

  // Mástiles / torres en A y B
  const drawMast = (t: number, ground: number, top: number) => {
    const x = xOf(t)
    const yGround = yOf(ground)
    const yTop = yOf(top)
    ctx.strokeStyle = '#38bdf8'
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.moveTo(x, yGround)
    ctx.lineTo(x, yTop)
    ctx.stroke()
    ctx.fillStyle = '#38bdf8'
    ctx.beginPath()
    ctx.arc(x, yTop, 3.5, 0, Math.PI * 2)
    ctx.fill()
  }
  drawMast(0, samples[0].terrainTotalM, samples[0].losElevM)
  drawMast(1, samples[samples.length - 1].terrainTotalM, samples[samples.length - 1].losElevM)

  // Punto crítico si hay obstrucción o intrusión Fresnel
  if (analysis.worstSample && analysis.status !== 'clear') {
    const ws = analysis.worstSample
    const wx = xOf(ws.t)
    const wyTerrain = yOf(ws.terrainTotalM)
    const wyLos = yOf(ws.losElevM)
    ctx.strokeStyle = statusColor
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(wx, wyTerrain)
    ctx.lineTo(wx, wyLos)
    ctx.stroke()
    ctx.fillStyle = statusColor
    ctx.beginPath()
    ctx.arc(wx, wyTerrain, 3.5, 0, Math.PI * 2)
    ctx.fill()
  }

  // Eje X (distancias)
  ctx.fillStyle = '#64748b'
  ctx.font = '10px monospace'
  ctx.textAlign = 'left'
  ctx.fillText('0 m', padL, padT + plotH + 14)
  ctx.textAlign = 'center'
  ctx.fillText(formatDistance(analysis.distanceM / 2), padL + plotW / 2, padT + plotH + 14)
  ctx.textAlign = 'right'
  ctx.fillText(formatDistance(analysis.distanceM), W - padR, padT + plotH + 14)

  // Leyenda inferior
  ctx.textAlign = 'left'
  ctx.fillStyle = '#94a3b8'
  ctx.font = '10px Arial, Helvetica, sans-serif'
  ctx.fillText(
    `Despeje mín.: ${analysis.minClearanceM >= 0 ? '+' : ''}${analysis.minClearanceM} m (${analysis.minClearancePct}% 1ª Fresnel)  ·  Elevación A: ${Math.round(samples[0].groundElevM)}m / B: ${Math.round(samples[samples.length - 1].groundElevM)}m`,
    14,
    H - 8,
  )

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
