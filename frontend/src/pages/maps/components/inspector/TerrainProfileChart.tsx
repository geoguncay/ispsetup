/**
 * Perfil del terreno entre dos puntos (gráfico SVG): terreno, línea de vista y 1ª zona de Fresnel.
 * Usa la elevación real de /map/elevation. Se muestra en los inspectores de enlace y de AP.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import { formatDistance, haversineMeters } from '../../types'

const SAMPLES = 48
const W = 320
const H = 150
const PL = 36
const PR = 8
const PT = 10
const PB = 18
const C_LIGHT = 299792458

export interface TerrainEnd {
  lat: number
  lng: number
  /** Altura de la antena sobre el terreno, en metros */
  heightM: number
}

interface ProfilePoint {
  t: number
  ground: number
  los: number
  r1: number
}

interface TerrainProfile {
  pts: ProfilePoint[]
  blocked: boolean
  fresnelWarn: boolean
  min: number
  max: number
}

function buildProfile(elev: number[], distM: number, hA: number, hB: number, freqMhz: number | null): TerrainProfile {
  const n = elev.length
  const losA = elev[0] + hA
  const losB = elev[n - 1] + hB
  const lambda = freqMhz ? C_LIGHT / (freqMhz * 1e6) : 0
  const pts = elev.map((ground, i) => {
    const t = i / (n - 1)
    const d1 = t * distM
    const d2 = (1 - t) * distM
    const r1 = lambda && distM > 0 ? Math.sqrt((lambda * d1 * d2) / distM) : 0
    return { t, ground, los: losA + (losB - losA) * t, r1 }
  })
  const inner = pts.slice(1, -1)
  const blocked = inner.some((p) => p.ground > p.los)
  const fresnelWarn = inner.some((p) => p.ground > p.los - 0.6 * p.r1)
  const values = pts.flatMap((p) => [p.ground, p.los + p.r1, p.los - p.r1])
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pad = Math.max(5, (max - min) * 0.08)
  return { pts, blocked, fresnelWarn, min: min - pad, max: max + pad }
}

export function TerrainProfileChart({ a, b, freqMhz }: { a: TerrainEnd; b: TerrainEnd; freqMhz: number | null }) {
  const distM = useMemo(() => haversineMeters([a.lat, a.lng], [b.lat, b.lng]), [a.lat, a.lng, b.lat, b.lng])
  const samplePoints = useMemo(
    () =>
      Array.from({ length: SAMPLES }, (_, i) => {
        const t = i / (SAMPLES - 1)
        return {
          latitude: a.lat + (b.lat - a.lat) * t,
          longitude: a.lng + (b.lng - a.lng) * t,
        }
      }),
    [a.lat, a.lng, b.lat, b.lng],
  )

  const query = useQuery<{ elevations: number[] }>({
    queryKey: ['map-terrain-profile', a.lat.toFixed(5), a.lng.toFixed(5), b.lat.toFixed(5), b.lng.toFixed(5)],
    queryFn: async () => (await api.post('/map/elevation', { points: samplePoints })).data,
    staleTime: 10 * 60 * 1000,
    retry: 0,
  })

  const profile = useMemo(() => {
    const elev = query.data?.elevations
    if (!elev || elev.length !== SAMPLES) return null
    return buildProfile(elev, distM, a.heightM, b.heightM, freqMhz)
  }, [query.data, distM, a.heightM, b.heightM, freqMhz])

  if (query.isPending) {
    return <div className="text-xs text-muted-foreground">Cargando terreno…</div>
  }
  if (!profile) {
    return <div className="text-xs text-muted-foreground">Sin datos de elevación para este tramo.</div>
  }

  const range = profile.max - profile.min
  const x = (t: number) => PL + t * (W - PL - PR)
  const y = (v: number) => PT + (1 - (v - profile.min) / range) * (H - PT - PB)
  const groundLine = profile.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.ground).toFixed(1)}`).join(' ')
  const groundArea = `${groundLine} L ${x(1).toFixed(1)} ${H - PB} L ${x(0).toFixed(1)} ${H - PB} Z`
  const losLine = profile.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.los).toFixed(1)}`).join(' ')
  const fresnelUpper = profile.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.los + p.r1).toFixed(1)}`).join(' ')
  const fresnelLower = [...profile.pts].reverse().map((p) => `L ${x(p.t).toFixed(1)} ${y(p.los - p.r1).toFixed(1)}`).join(' ')
  const fresnelArea = `${fresnelUpper} ${fresnelLower} Z`

  const status = profile.blocked
    ? { text: 'Línea de vista obstruida', color: 'text-red-400' }
    : profile.fresnelWarn
      ? { text: 'Zona de Fresnel comprometida', color: 'text-amber-400' }
      : { text: 'Línea de vista libre', color: 'text-emerald-400' }

  return (
    <div className="space-y-1.5">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto rounded-md bg-background/40" role="img" aria-label="Perfil del terreno">
        <path d={fresnelArea} fill="rgba(59,130,246,0.15)" />
        <path d={groundArea} fill="rgba(100,116,139,0.45)" />
        <path d={groundLine} fill="none" stroke="#94a3b8" strokeWidth={1.5} />
        <path d={losLine} fill="none" stroke={profile.blocked ? '#ef4444' : '#38bdf8'} strokeWidth={1.2} strokeDasharray="4 3" />
        <text x={PL - 4} y={PT + 4} textAnchor="end" className="fill-current text-[9px] text-muted-foreground">
          {Math.round(profile.max)} m
        </text>
        <text x={PL - 4} y={H - PB} textAnchor="end" className="fill-current text-[9px] text-muted-foreground">
          {Math.round(profile.min)} m
        </text>
        <text x={PL} y={H - 4} className="fill-current text-[9px] text-muted-foreground">A</text>
        <text x={W - PR} y={H - 4} textAnchor="end" className="fill-current text-[9px] text-muted-foreground">B</text>
      </svg>
      <div className="flex items-center justify-between text-[11px]">
        <span className={`font-semibold ${status.color}`}>{status.text}</span>
        <span className="text-muted-foreground">{formatDistance(distM)}</span>
      </div>
    </div>
  )
}
