/**
 * Capas de cobertura de un AP PtMP para los mapas de Dispositivos:
 * cono de cobertura, línea de azimut y icono girado hacia la dirección del sector.
 */
import { useEffect, useMemo, useRef } from 'react'
import { Marker, Polygon, Polyline, useMap } from 'react-leaflet'
import type L from 'leaflet'
import { destinationPoint } from '@/pages/maps/geo/rfPhysics'
import { sectorPolygonPoints } from '@/pages/maps/geo/mapTiles'
import { setRadioIconRotation } from '@/pages/maps/radio/radioIcons'

/** Valores por defecto cuando el AP aún no tiene cono configurado. */
export const DEFAULT_BEAMWIDTH_DEG = 60
export const DEFAULT_COVERAGE_RADIUS_M = 500

export const COVERAGE_COLOR = '#f97316'

interface ApCoverageConeProps {
  lat: number
  lng: number
  rotationDeg: number
  beamwidthDeg: number
  radiusM: number
}

/** Cono de cobertura del sector y línea que marca su dirección (azimut central). */
export function ApCoverageCone({ lat, lng, rotationDeg, beamwidthDeg, radiusM }: ApCoverageConeProps) {
  const cone = useMemo(
    () => sectorPolygonPoints(lat, lng, rotationDeg, beamwidthDeg, radiusM, 32),
    [lat, lng, rotationDeg, beamwidthDeg, radiusM],
  )
  const tip = useMemo(
    () => destinationPoint(lat, lng, rotationDeg, radiusM),
    [lat, lng, rotationDeg, radiusM],
  )
  return (
    <>
      <Polygon
        positions={cone}
        pathOptions={{ color: COVERAGE_COLOR, weight: 1.5, fillColor: COVERAGE_COLOR, fillOpacity: 0.15 }}
      />
      <Polyline
        positions={[[lat, lng], tip]}
        pathOptions={{ color: COVERAGE_COLOR, weight: 2, dashArray: '4 4', opacity: 0.9 }}
      />
    </>
  )
}

interface ApRotatedMarkerProps {
  position: [number, number]
  icon: L.DivIcon
  rotationDeg: number
  label?: string
  draggable?: boolean
  onDragEnd?: (lat: number, lng: number) => void
}

/** Marcador cuyo icono (ondas) gira hacia `rotationDeg`; se actualiza al mover el marcador. */
export function ApRotatedMarker({ position, icon, rotationDeg, draggable = false, onDragEnd }: ApRotatedMarkerProps) {
  const markerRef = useRef<L.Marker | null>(null)

  useEffect(() => {
    const el = markerRef.current?.getElement()
    if (el) setRadioIconRotation(el, rotationDeg)
  }, [rotationDeg, position])

  return (
    <Marker
      ref={markerRef}
      position={position}
      icon={icon}
      draggable={draggable}
      eventHandlers={{
        add: () => {
          const el = markerRef.current?.getElement()
          if (el) setRadioIconRotation(el, rotationDeg)
        },
        dragend: () => {
          const ll = markerRef.current?.getLatLng()
          if (ll && onDragEnd) onDragEnd(Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)))
        },
      }}
    />
  )
}

/** Encuadra el mapa para que quepan todos los puntos; se vuelve a encuadrar si cambian. */
export function FitBoundsOnce({ points }: { points: [number, number][] }) {
  const map = useMap()
  const key = JSON.stringify(points)
  useEffect(() => {
    map.fitBounds(JSON.parse(key) as [number, number][], { padding: [30, 30], maxZoom: 16 })
  }, [key, map])
  return null
}
