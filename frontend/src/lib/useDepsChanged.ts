import { useState } from 'react'

/**
 * Devuelve true en el primer render y cada vez que cambia alguna dependencia.
 *
 * Sustituye a un `useEffect` cuyo único efecto es ajustar estado local al cambiar algo:
 * el ajuste se hace durante el render, así no hay un render extra con valores viejos.
 */
export function useDepsChanged(deps: readonly unknown[]): boolean {
  const [previous, setPrevious] = useState<readonly unknown[] | null>(null)
  const changed =
    previous === null ||
    deps.length !== previous.length ||
    deps.some((dep, i) => !Object.is(dep, previous[i]))
  if (changed) setPrevious(deps)
  return changed
}
