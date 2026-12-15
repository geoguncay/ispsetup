/**
 * SectorCoverageLayer — Cobertura RF estilo UISP (Weak → Strong) con contorno punteado,
 * atenuación FSPL + patrón de antena + bloqueo real por terreno vía /api/map/elevation.
 * En modo edición (editable), muestra handles arrastrables para girar, extender el alcance
 * y ajustar la apertura (beamwidth) del cono directamente sobre el mapa.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { useQuery } from '@tanstack/react-query'
import { CircleMarker, ImageOverlay, Marker, Polygon, Polyline, Tooltip } from 'react-leaflet'
import api from '@/services/api'
import { bearingDeg } from '../radio/geo'
import { formatDistance, haversineMeters, type MapStyle, type SnapshotAccessPoint } from '../types'
import { sectorPolygonPoints } from './mapTiles'
import { nocSectorEdgeHandleIcon, nocSectorTipHandleIcon } from './nocIcons'
import { destinationPoint, earthBulgeM, fsplDb, signalToHeatmapRgba, signedAngleDiff } from './rfPhysics'

export interface SectorCoveragePatch {
  rotation_deg: number
  beamwidth_deg: number
  coverage_radius_m: number
}

interface Props {
  ap: SnapshotAccessPoint
  lat: number
  lng: number
  mapStyle: MapStyle
  isDarkTiles?: boolean
  selected: boolean
  editable?: boolean
  opacity?: number
  invertPalette?: boolean
  overrideCoverage?: SectorCoveragePatch | null
  onSelect: () => void
  onPreviewCoverage?: (patch: SectorCoveragePatch) => void
  onCommitCoverage?: (patch: SectorCoveragePatch) => void
}

const RAYS = 18
const RINGS = 10
const CANVAS_PX = 240
const DEFAULT_AP_HEIGHT_M = 12
const DEFAULT_CPE_HEIGHT_M = 6

function clampRadius(meters: number): number {
  const snapped = Math.round(meters / 10) * 10
  return Math.max(50, Math.min(100000, snapped))
}

function normalizeDeg(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360
}

function clampBeamwidth(deg: number): number {
  const rounded = Math.round(deg)
  if (rounded >= 352) return 360
  return Math.max(10, Math.min(360, rounded))
}

export function SectorCoverageLayer({
  ap,
  lat,
  lng,
  mapStyle,
  isDarkTiles,
  selected,
  editable = false,
  opacity = 0.56,
  invertPalette = false,
  overrideCoverage = null,
  onSelect,
  onPreviewCoverage,
  onCommitCoverage,
}: Props) {
  const rotation = overrideCoverage?.rotation_deg ?? ap.rotation_deg ?? 0
  const beamwidth = overrideCoverage?.beamwidth_deg ?? ap.beamwidth_deg ?? 90
  const radiusM = overrideCoverage?.coverage_radius_m ?? ap.coverage_radius_m ?? 1500
  const freqMhz = ap.frequency_mhz ?? 5500

  // Handle activo en arrastre: congelamos su prop `position` al punto inicial mientras Leaflet lo arrastra
  // para evitar saltos; al soltarlo (`dragend`) se reubica exactamente sobre el nuevo arco.
  const [activeDrag, setActiveDrag] = useState<{
    handle: 'tip' | 'left' | 'right'
    startPos: [number, number]
  } | null>(null)
  const isDragging = activeDrag !== null

  const livePatchRef = useRef<SectorCoveragePatch>({
    rotation_deg: rotation,
    beamwidth_deg: beamwidth,
    coverage_radius_m: radiusM,
  })
  useEffect(() => {
    if (!isDragging) {
      livePatchRef.current = {
        rotation_deg: rotation,
        beamwidth_deg: beamwidth,
        coverage_radius_m: radiusM,
      }
    }
  }, [isDragging, rotation, beamwidth, radiusM])

  // Malla polar (origen + RAYS x RINGS) para consultar elevación real del terreno
  const samplePoints = useMemo(() => {
    const pts: { latitude: number; longitude: number }[] = [{ latitude: lat, longitude: lng }]
    const startDeg = rotation - beamwidth / 2
    for (let r = 0; r < RAYS; r++) {
      const ang = startDeg + (beamwidth * r) / (RAYS - 1)
      for (let k = 1; k <= RINGS; k++) {
        const dist = (radiusM * k) / RINGS
        const [pLat, pLng] = destinationPoint(lat, lng, ang, dist)
        pts.push({ latitude: pLat, longitude: pLng })
      }
    }
    return pts
  }, [lat, lng, rotation, beamwidth, radiusM])

  const { data: elevations } = useQuery<number[]>({
    queryKey: [
      'sector-elevation',
      ap.id,
      lat.toFixed(4),
      lng.toFixed(4),
      Math.round(rotation / 3) * 3,
      beamwidth,
      radiusM,
    ],
    queryFn: async () => {
      const { data } = await api.post<{ elevations: number[] }>('/map/elevation', { points: samplePoints })
      return data.elevations
    },
    enabled: !isDragging && !overrideCoverage,
    staleTime: 10 * 60 * 1000,
    retry: 0,
  })

  // Contorno punteado del sector + puntos de control (punta de azimut y bordes laterales)
  const outline = useMemo(
    () => sectorPolygonPoints(lat, lng, rotation, beamwidth, radiusM, 32),
    [lat, lng, rotation, beamwidth, radiusM],
  )
  const azimuthTip = useMemo(() => destinationPoint(lat, lng, rotation, radiusM), [lat, lng, rotation, radiusM])
  const leftEdgeTip = useMemo(
    () => destinationPoint(lat, lng, rotation - beamwidth / 2, radiusM),
    [lat, lng, rotation, beamwidth, radiusM],
  )
  const rightEdgeTip = useMemo(
    () => destinationPoint(lat, lng, beamwidth >= 355 ? rotation + 90 : rotation + beamwidth / 2, radiusM),
    [lat, lng, rotation, beamwidth, radiusM],
  )

  // Bounding box exacto que envuelve al sector para el ImageOverlay
  const bounds = useMemo<[[number, number], [number, number]]>(() => {
    let minLat = lat
    let maxLat = lat
    let minLng = lng
    let maxLng = lng
    for (const [pLat, pLng] of outline) {
      if (pLat < minLat) minLat = pLat
      if (pLat > maxLat) maxLat = pLat
      if (pLng < minLng) minLng = pLng
      if (pLng > maxLng) maxLng = pLng
    }
    // Margen mínimo para evitar división por cero en sectores estrechos
    const padLat = Math.max(0.0002, (maxLat - minLat) * 0.03)
    const padLng = Math.max(0.0002, (maxLng - minLng) * 0.03)
    return [
      [minLat - padLat, minLng - padLng],
      [maxLat + padLat, maxLng + padLng],
    ]
  }, [outline, lat, lng])

  // Generar mapa de calor RF en canvas offscreen (se pausa durante el arrastre para mantener 60fps
  // y evitar superponer el mapa de calor anterior mientras se mueve el cono)
  const overlayUrl = useMemo<string | null>(() => {
    if (isDragging || typeof document === 'undefined') return null
    const canvas = document.createElement('canvas')
    canvas.width = CANVAS_PX
    canvas.height = CANVAS_PX
    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    const img = ctx.createImageData(CANVAS_PX, CANVAS_PX)
    const [[minLat, minLng], [maxLat, maxLng]] = bounds
    const latSpan = maxLat - minLat
    const lngSpan = maxLng - minLng
    const cosLat = Math.cos((lat * Math.PI) / 180)

    // Precalcular señal dBm en cada nodo polar (RAYS x RINGS)
    const gridDbm: number[][] = Array.from({ length: RAYS }, () => new Array<number>(RINGS).fill(-120))
    const hasElev = Boolean(elevations && elevations.length === samplePoints.length)
    const apHeightM = ap.antenna_height_m ?? DEFAULT_AP_HEIGHT_M
    const apElev = hasElev ? elevations![0] + apHeightM : apHeightM
    // EIRP típico WISP 5GHz (~38 dBm) + ganancia CPE (~18 dBi) = 56 dBm base
    const linkBudgetBase = ap.status === 'offline' ? 30 : 56

    for (let r = 0; r < RAYS; r++) {
      const rayAngle = rotation - beamwidth / 2 + (beamwidth * r) / (RAYS - 1)
      const angleNorm = beamwidth >= 355 ? 0 : signedAngleDiff(rayAngle, rotation) / (beamwidth / 2)
      const antennaRollOff = -11 * angleNorm * angleNorm

      let maxHorizonSlope = -Infinity
      for (let k = 1; k <= RINGS; k++) {
        const dist = (radiusM * k) / RINGS
        const pathLoss = fsplDb(dist, freqMhz)
        let terrainLoss = 0

        if (hasElev) {
          const idx = 1 + r * RINGS + (k - 1)
          const groundElev = elevations![idx] + earthBulgeM(dist, 0.5)
          const rxElev = groundElev + DEFAULT_CPE_HEIGHT_M
          const slopeToRx = (rxElev - apElev) / dist
          const groundSlope = (groundElev - apElev) / dist

          if (k > 1 && slopeToRx < maxHorizonSlope) {
            // Punto en sombra de terreno detrás de una elevación
            const clearanceDropM = (maxHorizonSlope - slopeToRx) * dist
            terrainLoss = 10 + Math.min(35, clearanceDropM * 0.9)
          }
          if (groundSlope > maxHorizonSlope) maxHorizonSlope = groundSlope
        }

        // Factor de alcance visual para que la señal decaiga suavemente dentro del radio configurado
        const edgeFade = Math.pow(k / RINGS, 1.35) * 14
        gridDbm[r][k - 1] = linkBudgetBase - pathLoss + antennaRollOff - terrainLoss - edgeFade + 44
      }
    }

    // Rasterizar con interpolación bilineal sobre el bounding box
    const metersPerDegLat = 111320
    const metersPerDegLng = 111320 * cosLat
    const halfBeam = beamwidth / 2

    for (let py = 0; py < CANVAS_PX; py++) {
      const pLat = maxLat - (py / (CANVAS_PX - 1)) * latSpan
      const dy = (pLat - lat) * metersPerDegLat

      for (let px = 0; px < CANVAS_PX; px++) {
        const pLng = minLng + (px / (CANVAS_PX - 1)) * lngSpan
        const dx = (pLng - lng) * metersPerDegLng
        const dist = Math.hypot(dx, dy)
        if (dist > radiusM || dist < 1) continue

        const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
        const diff = signedAngleDiff(bearing, rotation)
        if (beamwidth < 355 && Math.abs(diff) > halfBeam) continue

        const rayFloat =
          beamwidth >= 355
            ? ((bearing / 360) * (RAYS - 1)) % (RAYS - 1)
            : ((diff + halfBeam) / beamwidth) * (RAYS - 1)
        const ringFloat = (dist / radiusM) * (RINGS - 1)

        const r0 = Math.max(0, Math.min(RAYS - 2, Math.floor(rayFloat)))
        const k0 = Math.max(0, Math.min(RINGS - 2, Math.floor(ringFloat)))
        const rf = Math.max(0, Math.min(1, rayFloat - r0))
        const kf = Math.max(0, Math.min(1, ringFloat - k0))

        const v00 = gridDbm[r0][k0]
        const v10 = gridDbm[r0 + 1][k0]
        const v01 = gridDbm[r0][k0 + 1]
        const v11 = gridDbm[r0 + 1][k0 + 1]
        const dbm = (v00 * (1 - rf) + v10 * rf) * (1 - kf) + (v01 * (1 - rf) + v11 * rf) * kf

        const [R, G, B, A] = signalToHeatmapRgba(dbm, -88, -52, invertPalette)
        if (A === 0) continue

        const offset = (py * CANVAS_PX + px) * 4
        img.data[offset] = R
        img.data[offset + 1] = G
        img.data[offset + 2] = B
        img.data[offset + 3] = selected ? Math.min(235, A + 25) : A
      }
    }

    ctx.putImageData(img, 0, 0)
    return canvas.toDataURL('image/png')
  }, [isDragging, bounds, elevations, samplePoints.length, lat, lng, rotation, beamwidth, radiusM, freqMhz, ap.status, ap.antenna_height_m, selected, invertPalette])

  const isLightMap = isDarkTiles !== undefined ? !isDarkTiles && mapStyle !== 'satellite' : mapStyle === 'streets' || mapStyle === 'topo'
  const outlineColor = selected
    ? isLightMap
      ? '#0284c7'
      : '#38bdf8'
    : isLightMap
      ? '#1e293b'
      : '#e2e8f0'
  const haloColor = isLightMap ? '#ffffff' : '#020617'

  const handleTipDrag = (ll: L.LatLng) => {
    const next: SectorCoveragePatch = {
      rotation_deg: normalizeDeg(bearingDeg([lat, lng], [ll.lat, ll.lng])),
      beamwidth_deg: livePatchRef.current.beamwidth_deg,
      coverage_radius_m: clampRadius(haversineMeters([lat, lng], [ll.lat, ll.lng])),
    }
    livePatchRef.current = next
    onPreviewCoverage?.(next)
  }

  const handleEdgeDrag = (ll: L.LatLng) => {
    const angleToHandle = bearingDeg([lat, lng], [ll.lat, ll.lng])
    const halfAngle = Math.abs(signedAngleDiff(angleToHandle, livePatchRef.current.rotation_deg))
    const next: SectorCoveragePatch = {
      rotation_deg: livePatchRef.current.rotation_deg,
      beamwidth_deg: clampBeamwidth(halfAngle * 2),
      coverage_radius_m: livePatchRef.current.coverage_radius_m,
    }
    livePatchRef.current = next
    onPreviewCoverage?.(next)
  }

  const finishDrag = () => {
    const committed = livePatchRef.current
    setActiveDrag(null)
    onCommitCoverage?.(committed)
  }

  const tipPosition: [number, number] = activeDrag?.handle === 'tip' ? activeDrag.startPos : azimuthTip
  const leftPosition: [number, number] = activeDrag?.handle === 'left' ? activeDrag.startPos : leftEdgeTip
  const rightPosition: [number, number] = activeDrag?.handle === 'right' ? activeDrag.startPos : rightEdgeTip

  return (
    <>
      {overlayUrl && (
        <ImageOverlay
          url={overlayUrl}
          bounds={bounds}
          opacity={isDragging ? Math.min(0.22, opacity * 0.35) : opacity}
          pane="rf-coverage-pane"
        />
      )}
      {/* Halo suave debajo de la línea punteada del cono para que destaque sobre cualquier mapa base */}
      <Polygon
        positions={outline}
        pane="rf-sector-outline-pane"
        pathOptions={{
          color: haloColor,
          weight: selected ? 4.2 : 3.4,
          opacity: 0.72,
          dashArray: '6 5',
          fillOpacity: 0,
        }}
        interactive={false}
      />
      <Polygon
        positions={outline}
        pane="rf-sector-outline-pane"
        pathOptions={{
          color: outlineColor,
          weight: selected ? 2.4 : 1.8,
          opacity: 0.95,
          dashArray: '6 5',
          fillColor: outlineColor,
          fillOpacity: isDragging ? 0.16 : 0,
        }}
        eventHandlers={{
          click: (e) => {
            L.DomEvent.stopPropagation(e)
            onSelect()
          },
        }}
      />

      {/* Línea guía central y lectura en vivo mientras se gira / extiende el cono */}
      {editable && isDragging && (
        <Polyline
          positions={[[lat, lng], azimuthTip]}
          pane="rf-sector-outline-pane"
          pathOptions={{
            color: outlineColor,
            weight: 1.8,
            opacity: 0.85,
            dashArray: '4 4',
          }}
          interactive={false}
        />
      )}

      {/* Indicador pasivo de azimut cuando NO está en modo edición */}
      {!editable && beamwidth < 355 && (
        <CircleMarker
          center={azimuthTip}
          radius={5}
          pane="rf-sector-outline-pane"
          pathOptions={{
            color: haloColor,
            weight: 2,
            fillColor: outlineColor,
            fillOpacity: 1,
          }}
          interactive={false}
        />
      )}

      {/* Handles interactivos en modo edición: punta (girar + extender) y bordes laterales (apertura) */}
      {editable && (
        <>
          <Marker
            position={tipPosition}
            icon={nocSectorTipHandleIcon()}
            draggable
            zIndexOffset={720}
            eventHandlers={{
              click: (e) => L.DomEvent.stopPropagation(e),
              dragstart: () => {
                livePatchRef.current = {
                  rotation_deg: rotation,
                  beamwidth_deg: beamwidth,
                  coverage_radius_m: radiusM,
                }
                setActiveDrag({ handle: 'tip', startPos: azimuthTip })
              },
              drag: (e) => handleTipDrag(e.target.getLatLng()),
              dragend: (e) => {
                handleTipDrag(e.target.getLatLng())
                finishDrag()
              },
            }}
          >
            <Tooltip
              key={isDragging ? 'live' : 'idle'}
              permanent={isDragging && activeDrag?.handle === 'tip'}
              direction="top"
              offset={[0, -14]}
              className="noc-map-tooltip"
            >
              {isDragging
                ? `${rotation}° · ${formatDistance(radiusM)} · ${beamwidth}°`
                : 'Arrastra para girar y extender alcance'}
            </Tooltip>
          </Marker>

          {beamwidth < 355 && (
            <Marker
              position={leftPosition}
              icon={nocSectorEdgeHandleIcon()}
              draggable
              zIndexOffset={710}
              eventHandlers={{
                click: (e) => L.DomEvent.stopPropagation(e),
                dragstart: () => {
                  livePatchRef.current = {
                    rotation_deg: rotation,
                    beamwidth_deg: beamwidth,
                    coverage_radius_m: radiusM,
                  }
                  setActiveDrag({ handle: 'left', startPos: leftEdgeTip })
                },
                drag: (e) => handleEdgeDrag(e.target.getLatLng()),
                dragend: (e) => {
                  handleEdgeDrag(e.target.getLatLng())
                  finishDrag()
                },
              }}
            >
              <Tooltip
                key={isDragging ? 'live' : 'idle'}
                permanent={isDragging && activeDrag?.handle === 'left'}
                direction="top"
                offset={[0, -12]}
                className="noc-map-tooltip"
              >
                {isDragging ? `Apertura ${beamwidth}°` : 'Arrastra para ajustar apertura'}
              </Tooltip>
            </Marker>
          )}

          <Marker
            position={rightPosition}
            icon={nocSectorEdgeHandleIcon()}
            draggable
            zIndexOffset={710}
            eventHandlers={{
              click: (e) => L.DomEvent.stopPropagation(e),
              dragstart: () => {
                livePatchRef.current = {
                  rotation_deg: rotation,
                  beamwidth_deg: beamwidth,
                  coverage_radius_m: radiusM,
                }
                setActiveDrag({ handle: 'right', startPos: rightEdgeTip })
              },
              drag: (e) => handleEdgeDrag(e.target.getLatLng()),
              dragend: (e) => {
                handleEdgeDrag(e.target.getLatLng())
                finishDrag()
              },
            }}
          >
            <Tooltip
              key={isDragging ? 'live' : 'idle'}
              permanent={isDragging && activeDrag?.handle === 'right'}
              direction="top"
              offset={[0, -12]}
              className="noc-map-tooltip"
            >
              {isDragging ? `Apertura ${beamwidth}°` : 'Arrastra para ajustar apertura'}
            </Tooltip>
          </Marker>
        </>
      )}
    </>
  )
}
