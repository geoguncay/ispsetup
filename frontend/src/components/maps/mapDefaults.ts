/**
 * Valores por defecto y marcador de los mapas de selección de punto.
 */
import L from 'leaflet'

/** Centro por defecto del mapa (Quito, Ecuador). */
export const DEFAULT_CENTER: [number, number] = [-0.180653, -78.467834]

/** Icono de marcador en SVG con el color indicado (hexadecimal sin `#`). */
export function createMarkerIcon(colorHex: string) {
  const svg = `data:image/svg+xml;utf8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="%23${colorHex}" width="36" height="36">
    <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
  </svg>
`)}`
  return L.icon({
    iconUrl: svg,
    iconSize: [36, 36],
    iconAnchor: [18, 36],
    popupAnchor: [0, -30],
  })
}
