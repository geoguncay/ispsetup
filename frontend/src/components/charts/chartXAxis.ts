import { useSyncExternalStore } from 'react'

/** Pantallas de teléfono: por debajo de este ancho las etiquetas del eje X se giran. */
const NARROW_QUERY = '(max-width: 640px)'

function subscribeNarrow(onChange: () => void) {
  const mql = window.matchMedia(NARROW_QUERY)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

/** true en móvil. Se reevalúa al cambiar el ancho de la ventana. */
export function useIsNarrow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  )
}

export interface ChartXAxisLayout {
  /** Espacio mínimo (px) entre etiquetas; Recharts oculta las que chocan. */
  minTickGap: number
  /** Solo en móvil: las etiquetas se giran para que no se encimen. */
  angle: number
  textAnchor: 'start' | 'middle' | 'end'
  /** Alto reservado para las etiquetas (px). */
  height: number
  interval: 'preserveStartEnd'
  tick: { fontSize: number; fill: string; fontFamily?: string }
}

/**
 * Configuración del eje X para gráficas de línea o área.
 * Siempre conserva la primera y la última etiqueta y reparte el resto sin encimarse.
 * En móvil las etiquetas se giran; en escritorio quedan horizontales con más separación.
 */
export function useChartXAxisLayout(): ChartXAxisLayout {
  const narrow = useIsNarrow()
  const fill = 'rgba(255, 255, 255, 0.45)'
  return narrow
    ? {
        minTickGap: 14,
        angle: -40,
        textAnchor: 'end',
        height: 52,
        interval: 'preserveStartEnd',
        tick: { fontSize: 9, fill, fontFamily: 'monospace' },
      }
    : {
        minTickGap: 36,
        angle: 0,
        textAnchor: 'middle',
        height: 28,
        interval: 'preserveStartEnd',
        tick: { fontSize: 10, fill, fontFamily: 'monospace' },
      }
}

/**
 * Hora para los ejes: respeta el formato de Ajustes › Sistema (12 o 24 h).
 * En 12 h no se repite "a. m." / "p. m." en cada etiqueta; el tooltip sigue mostrando la hora completa.
 */
export function formatAxisTime(date: Date, hour12: boolean): string {
  const minutes = String(date.getMinutes()).padStart(2, '0')
  if (!hour12) return `${String(date.getHours()).padStart(2, '0')}:${minutes}`
  return `${date.getHours() % 12 || 12}:${minutes}`
}
