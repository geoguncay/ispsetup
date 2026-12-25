/**
 * ApLocationMapPicker — Selector de ubicación geográfica interactivo en mapa (Leaflet)
 * para los modales de AP (PtMP) y enlaces PtP, alineado con Routers y Balanceadores.
 */
import { useEffect, useRef } from 'react'
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import type L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Crosshair, MapPin, Trash2 } from 'lucide-react'
import { apIcon, setRadioIconRotation, stationIcon } from '@/pages/maps/radio/radioIcons'
import { bearingDeg } from '@/pages/maps/radio/geo'
import { ApCoverageCone, DEFAULT_BEAMWIDTH_DEG, DEFAULT_COVERAGE_RADIUS_M } from './ApCoverageLayers'

// Centrado por defecto en Quito, Ecuador (igual que RouterFormDialog y LoadBalancerFormDialog)
const DEFAULT_MAP_CENTER: [number, number] = [-0.180653, -78.467834]

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function formatDistance(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`
}

function MapClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      onPick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)))
    },
  })
  return null
}

function MapFlyController({ flyTarget }: { flyTarget: [number, number] | null }) {
  const map = useMap()
  const lastFlyKey = useRef('')

  useEffect(() => {
    if (!flyTarget) return
    const key = `${flyTarget[0].toFixed(6)},${flyTarget[1].toFixed(6)}`
    if (key !== lastFlyKey.current) {
      lastFlyKey.current = key
      map.flyTo(flyTarget, Math.max(map.getZoom(), 14), { duration: 0.9 })
    }
  }, [flyTarget, map])

  return null
}

function RotatableMarker({
  position,
  icon,
  rotationDeg = 0,
  label,
  onDragEnd,
}: {
  position: [number, number]
  icon: L.DivIcon
  rotationDeg?: number
  label?: string
  onDragEnd: (lat: number, lng: number) => void
}) {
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
      draggable
      eventHandlers={{
        add: () => {
          const el = markerRef.current?.getElement()
          if (el) setRadioIconRotation(el, rotationDeg)
        },
        dragend: () => {
          const ll = markerRef.current?.getLatLng()
          if (ll) onDragEnd(Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)))
        },
      }}
    >
      {label && (
        <Tooltip direction="top" offset={[0, -16]}>
          {label}
        </Tooltip>
      )}
    </Marker>
  )
}

interface SingleProps {
  lat: number | null
  lng: number | null
  role?: 'ap' | 'station'
  rotationDeg?: number
  /** Ancho de haz y radio del cono de cobertura (solo AP). */
  beamwidthDeg?: number | null
  coverageRadiusM?: number | null
  flyTarget: [number, number] | null
  onSelect: (lat: number, lng: number) => void
  onUseCurrentLocation: () => void
  onClear?: () => void
  title?: string
  heightClass?: string
}

export function SingleApLocationMap({
  lat,
  lng,
  role = 'ap',
  rotationDeg = 0,
  beamwidthDeg,
  coverageRadiusM,
  flyTarget,
  onSelect,
  onUseCurrentLocation,
  onClear,
  title = 'Marcar ubicación del AP en el mapa',
  heightClass = 'h-60',
}: SingleProps) {
  const hasCoords = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)
  const initialCenter: [number, number] = hasCoords ? [lat, lng] : DEFAULT_MAP_CENTER

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-brand-400" />
          {title}
        </span>
        <div className="flex items-center gap-3">
          {hasCoords && onClear && (
            <button
              type="button"
              onClick={onClear}
              className="text-xs text-muted-foreground hover:text-destructive transition-colors inline-flex items-center gap-1 cursor-pointer"
              title="Quitar coordenadas"
            >
              <Trash2 className="w-3 h-3" />
              Limpiar
            </button>
          )}
          <button
            type="button"
            onClick={onUseCurrentLocation}
            className="text-xs text-brand-400 hover:text-brand-300 transition-colors inline-flex items-center gap-1 font-semibold cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5" />
            Usar mi ubicación actual
          </button>
        </div>
      </div>

      <div className={`${heightClass} rounded-xl border border-border overflow-hidden relative`}>
        <MapContainer
          center={initialCenter}
          zoom={hasCoords ? 14 : 12}
          scrollWheelZoom
          style={{ height: '100%', width: '100%', zIndex: 10 }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapClickHandler onPick={onSelect} />
          <MapFlyController flyTarget={flyTarget} />
          {hasCoords && role === 'ap' && (
            <ApCoverageCone
              lat={lat}
              lng={lng}
              rotationDeg={rotationDeg}
              beamwidthDeg={beamwidthDeg ?? DEFAULT_BEAMWIDTH_DEG}
              radiusM={coverageRadiusM ?? DEFAULT_COVERAGE_RADIUS_M}
            />
          )}
          {hasCoords && (
            <RotatableMarker
              position={[lat, lng]}
              icon={role === 'station' ? stationIcon : apIcon}
              rotationDeg={role === 'ap' ? rotationDeg : 0}
              onDragEnd={onSelect}
            />
          )}
        </MapContainer>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Haz clic en el mapa o arrastra el marcador para definir las coordenadas exactas.
      </p>
    </div>
  )
}

interface PtpMapProps {
  apLat: number | null
  apLng: number | null
  stLat: number | null
  stLng: number | null
  activeSide: 'ap' | 'station'
  onActiveSideChange: (side: 'ap' | 'station') => void
  flyTarget: [number, number] | null
  onSelect: (side: 'ap' | 'station', lat: number, lng: number) => void
  onUseCurrentLocation: (side: 'ap' | 'station') => void
}

export function PtpLocationMap({
  apLat,
  apLng,
  stLat,
  stLng,
  activeSide,
  onActiveSideChange,
  flyTarget,
  onSelect,
  onUseCurrentLocation,
}: PtpMapProps) {
  const hasAp = apLat != null && apLng != null && Number.isFinite(apLat) && Number.isFinite(apLng)
  const hasSt = stLat != null && stLng != null && Number.isFinite(stLat) && Number.isFinite(stLng)
  const initialCenter: [number, number] = hasAp
    ? [apLat, apLng]
    : hasSt
      ? [stLat, stLng]
      : DEFAULT_MAP_CENTER

  const distance = hasAp && hasSt ? haversineMeters(apLat, apLng, stLat, stLng) : null
  // Cada antena apunta hacia la otra; se recalcula al mover cualquiera de los dos marcadores
  const apBearing = hasAp && hasSt ? bearingDeg([apLat, apLng], [stLat, stLng]) : 0
  const stBearing = hasAp && hasSt ? bearingDeg([stLat, stLng], [apLat, apLng]) : 0

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-brand-400" />
            Marcar en el mapa:
          </span>
          <div className="inline-flex rounded-lg bg-secondary/50 p-0.5 border border-border/60">
            <button
              type="button"
              onClick={() => onActiveSideChange('ap')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                activeSide === 'ap'
                  ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              Extremo A · AP
            </button>
            <button
              type="button"
              onClick={() => onActiveSideChange('station')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                activeSide === 'station'
                  ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              Extremo B · Estación
            </button>
          </div>
          {distance != null && (
            <span className="text-[11px] font-mono text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-md">
              Distancia: {formatDistance(distance)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onUseCurrentLocation(activeSide)}
          className="text-xs text-brand-400 hover:text-brand-300 transition-colors inline-flex items-center gap-1 font-semibold cursor-pointer"
        >
          <Crosshair className="w-3.5 h-3.5" />
          Usar mi ubicación ({activeSide === 'ap' ? 'Extremo A' : 'Extremo B'})
        </button>
      </div>

      <div className="h-64 rounded-xl border border-border overflow-hidden relative">
        <MapContainer
          center={initialCenter}
          zoom={hasAp || hasSt ? 13 : 12}
          scrollWheelZoom
          style={{ height: '100%', width: '100%', zIndex: 10 }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapClickHandler onPick={(lat, lng) => onSelect(activeSide, lat, lng)} />
          <MapFlyController flyTarget={flyTarget} />
          {hasAp && hasSt && (
            <Polyline
              positions={[
                [apLat, apLng],
                [stLat, stLng],
              ]}
              pathOptions={{ color: '#f59e0b', weight: 2.5, dashArray: '6 6', opacity: 0.9 }}
            />
          )}
          {hasAp && (
            <RotatableMarker
              position={[apLat, apLng]}
              icon={apIcon}
              rotationDeg={apBearing}
              label="Extremo A · AP"
              onDragEnd={(lat, lng) => onSelect('ap', lat, lng)}
            />
          )}
          {hasSt && (
            <RotatableMarker
              position={[stLat, stLng]}
              icon={stationIcon}
              rotationDeg={stBearing}
              label="Extremo B · Estación"
              onDragEnd={(lat, lng) => onSelect('station', lat, lng)}
            />
          )}
        </MapContainer>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Selecciona el extremo arriba y haz clic en el mapa (o arrastra cada marcador) para ubicar el enlace.
      </p>
    </div>
  )
}
