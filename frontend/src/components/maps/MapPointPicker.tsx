/**
 * Piezas de mapa Leaflet para elegir un punto: clic para fijar coordenadas y
 * sincronización de la vista con un centro o destino.
 */
import { useEffect, useRef } from 'react'
import { useMap, useMapEvents } from 'react-leaflet'
import { DEFAULT_CENTER } from './mapDefaults'

/** Al hacer clic en el mapa, informa la latitud y longitud con 6 decimales. */
export function MapClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      onPick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)))
    },
  })
  return null
}

/** Sincroniza la vista con el centro actual y hace fly-to cuando cambia el destino. */
export function MapCenterSync({ center, flyTarget }: { center: [number, number]; flyTarget: [number, number] | null }) {
  const map = useMap()
  const lastFlyKey = useRef('')

  useEffect(() => {
    if (center[0] !== DEFAULT_CENTER[0] || center[1] !== DEFAULT_CENTER[1]) {
      map.setView(center, map.getZoom())
    }
  }, [center, map])

  useEffect(() => {
    if (flyTarget) {
      const key = `${flyTarget[0].toFixed(6)},${flyTarget[1].toFixed(6)}`
      if (key !== lastFlyKey.current) {
        lastFlyKey.current = key
        map.flyTo(flyTarget, 14, { duration: 1.0 })
      }
    }
  }, [flyTarget, map])

  return null
}
