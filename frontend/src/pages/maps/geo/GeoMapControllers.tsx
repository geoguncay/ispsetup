/**
 * GeoMapControllers — Controladores internos de Leaflet (resize, auto-fit, eventos y pulso de foco).
 */
import { useEffect, useRef, useState } from 'react'
import type L from 'leaflet'
import { CircleMarker, useMap, useMapEvents } from 'react-leaflet'
import { fitMapToPoints } from './geoFit'

export function MapAutoResize({ containerRef }: { containerRef: React.RefObject<HTMLDivElement | null> }) {
  const map = useMap()
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [map, containerRef])
  return null
}

/** Bloquea o libera el arrastre del mapa (el zoom con rueda y botones sigue activo). */
export function MapPanLock({ locked }: { locked: boolean }) {
  const map = useMap()
  useEffect(() => {
    if (locked) map.dragging.disable()
    else map.dragging.enable()
  }, [map, locked])
  return null
}

export function MapInstanceBridge({
  mapRef,
  onZoomChange,
}: {
  mapRef: React.MutableRefObject<L.Map | null>
  onZoomChange?: (zoom: number) => void
}) {
  const map = useMap()
  useEffect(() => {
    mapRef.current = map
    onZoomChange?.(map.getZoom())
    return () => {
      mapRef.current = null
    }
  }, [map, mapRef, onZoomChange])

  useMapEvents({
    zoomend() {
      onZoomChange?.(map.getZoom())
    },
  })
  return null
}

export function MapAutoFit({
  points,
  filterKey,
  fallbackPoint,
}: {
  points: [number, number][]
  filterKey: string
  fallbackPoint?: [number, number] | null
}) {
  const map = useMap()
  const lastFittedKey = useRef<string | null>(null)
  const didInitial = useRef(false)

  useEffect(() => {
    const filterChanged = lastFittedKey.current !== null && lastFittedKey.current !== filterKey
    const targetPoints = points.length > 0 ? points : fallbackPoint ? [fallbackPoint] : []

    if (filterChanged) {
      lastFittedKey.current = filterKey
      if (targetPoints.length > 0) {
        fitMapToPoints(map, points, fallbackPoint, true)
      }
      return
    }

    if (!didInitial.current && targetPoints.length > 0) {
      didInitial.current = true
      lastFittedKey.current = filterKey
      fitMapToPoints(map, points, fallbackPoint, false)
    }
  }, [map, points, filterKey, fallbackPoint])

  return null
}

export function MapClickBridge({
  enabled,
  allowContextMenu,
  trackHover,
  onClick,
  onClearContextMenu,
  onContextMenu,
  onHover,
}: {
  enabled: boolean
  allowContextMenu: boolean
  trackHover: boolean
  onClick: (lat: number, lng: number) => void
  onClearContextMenu: () => void
  onContextMenu: (lat: number, lng: number) => void
  onHover: (pos: [number, number] | null) => void
}) {
  useMapEvents({
    click(e) {
      onClearContextMenu()
      if (enabled) onClick(e.latlng.lat, e.latlng.lng)
    },
    contextmenu(e) {
      if (!allowContextMenu) return
      e.originalEvent.preventDefault()
      onContextMenu(e.latlng.lat, e.latlng.lng)
    },
    mousemove(e) {
      if (trackHover) onHover([e.latlng.lat, e.latlng.lng])
    },
    mouseout() {
      if (trackHover) onHover(null)
    },
  })
  return null
}

export function MapFocusFly({
  focusTarget,
  coordByKey,
}: {
  focusTarget: { key: string; nonce: number } | null
  coordByKey: Map<string, [number, number]>
}) {
  const map = useMap()
  const [expiredNonce, setExpiredNonce] = useState<number | null>(null)
  const pos = focusTarget ? coordByKey.get(focusTarget.key) ?? null : null
  const activeNonce = focusTarget?.nonce ?? null

  useEffect(() => {
    if (!focusTarget || !pos) return
    map.flyTo(pos, Math.max(map.getZoom(), 15), { duration: 0.65 })
    const nonce = focusTarget.nonce
    const timer = window.setTimeout(() => setExpiredNonce(nonce), 2600)
    return () => window.clearTimeout(timer)
  }, [focusTarget, pos, map])

  if (!pos || activeNonce == null || expiredNonce === activeNonce) return null
  return (
    <CircleMarker
      center={pos}
      radius={22}
      pathOptions={{
        color: '#38bdf8',
        weight: 2.5,
        fillColor: '#38bdf8',
        fillOpacity: 0.14,
        className: 'map-focus-ring',
      }}
      interactive={false}
    />
  )
}
