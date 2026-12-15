/**
 * useCanvasTheme / useMapTheme — Gestionan el tema ('dark' | 'light' | 'system')
 * persistido en localStorage para el lienzo de topología y el mapa geográfico.
 */
import { useCallback, useEffect, useState } from 'react'
import type { CanvasTheme } from '../types'

const CANVAS_STORAGE_KEY = 'noc-canvas-theme'
const MAP_STORAGE_KEY = 'noc-map-theme'

function readStoredTheme(storageKey: string, fallback: CanvasTheme): CanvasTheme {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw
  } catch {
    // ignore storage errors
  }
  return fallback
}

function useStoredTheme(storageKey: string, fallback: CanvasTheme) {
  const [theme, setThemeState] = useState<CanvasTheme>(() => readStoredTheme(storageKey, fallback))
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true,
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const setTheme = useCallback(
    (next: CanvasTheme) => {
      setThemeState(next)
      try {
        window.localStorage.setItem(storageKey, next)
      } catch {
        // ignore storage errors
      }
    },
    [storageKey],
  )

  const resolvedTheme: 'dark' | 'light' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

  return { theme, setTheme, resolvedTheme, isLight: resolvedTheme === 'light' }
}

export function useCanvasTheme() {
  const { theme, setTheme, resolvedTheme, isLight } = useStoredTheme(CANVAS_STORAGE_KEY, 'dark')
  return { canvasTheme: theme, setCanvasTheme: setTheme, resolvedTheme, isLight }
}

export function useMapTheme() {
  const { theme, setTheme, resolvedTheme, isLight } = useStoredTheme(MAP_STORAGE_KEY, 'light')
  return { mapTheme: theme, setMapTheme: setTheme, resolvedTheme, isLight }
}
