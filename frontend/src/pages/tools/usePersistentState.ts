import { useEffect, useState } from 'react'

/** useState que recuerda el valor en localStorage (los últimos datos usados en la herramienta). */
export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw ? { ...initial, ...JSON.parse(raw) } : initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* almacenamiento lleno o bloqueado: la herramienta sigue funcionando sin recordar */
    }
  }, [key, value])
  return [value, setValue] as const
}
