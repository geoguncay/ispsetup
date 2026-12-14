/**
 * useCanvasTheme — Gestiona el tema del lienzo de topología: 'dark' | 'light' | 'system'.
 */
import { useEffect, useState } from 'react'
import type { CanvasTheme } from '../types'

const STORAGE_KEY = 'noc-canvas-theme'

function readStoredTheme(): CanvasTheme {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw
  } catch {
    // ignore storage errors
  }
  return 'dark'
}

export function useCanvasTheme() {
  const [canvasTheme, setCanvasThemeState] = useState<CanvasTheme>(readStoredTheme)
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true,
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const setCanvasTheme = (next: CanvasTheme) => {
    setCanvasThemeState(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // ignore storage errors
    }
  }

  const resolvedTheme: 'dark' | 'light' =
    canvasTheme === 'system' ? (systemDark ? 'dark' : 'light') : canvasTheme

  return { canvasTheme, setCanvasTheme, resolvedTheme, isLight: resolvedTheme === 'light' }
}
