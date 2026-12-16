/**
 * Cargo por cancelación anticipada (vista previa en el catálogo). El cálculo que vale es el del backend
 * (Fase 6, `services/contract.py`); esta función debe seguir la misma regla:
 *
 * - prorated: beneficio × meses que faltan / meses de permanencia.
 * - fixed: valor fijo.
 * - remaining_months: valor × meses que faltan.
 *
 * `monthsElapsed` es el mes en curso de la permanencia; los meses que faltan son los meses enteros
 * restantes. Fuera de la permanencia el cargo es 0.
 */
export type EarlyTerminationMode = 'prorated' | 'fixed' | 'remaining_months'

export function earlyTerminationFee({ mode, value, benefit, commitmentMonths, monthsElapsed }: {
  mode: EarlyTerminationMode
  value: number
  benefit: number
  commitmentMonths: number
  monthsElapsed: number
}): number {
  if (commitmentMonths <= 0 || monthsElapsed >= commitmentMonths) return 0
  const remaining = commitmentMonths - monthsElapsed
  let fee: number
  if (mode === 'fixed') fee = value
  else if (mode === 'remaining_months') fee = value * remaining
  else fee = (benefit * remaining) / commitmentMonths
  return Math.round(fee * 100) / 100
}
