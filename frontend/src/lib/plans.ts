/**
 * Catálogo comercial de planes: estados y reglas de qué planes se ofrecen al asignar.
 *
 * - active: se ofrece a todos.
 * - hidden: solo lo asigna un administrador (planes corporativos o a medida).
 * - discontinued: ya no se ofrece; sus clientes lo conservan.
 */
export type PlanStatus = 'active' | 'discontinued' | 'hidden'
export type PlanCategory = 'residential' | 'business' | 'other'
export type Medium = 'fiber' | 'radio'

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  active: 'Activo',
  hidden: 'Oculto',
  discontinued: 'Descontinuado',
}

export const PLAN_CATEGORY_LABELS: Record<PlanCategory, string> = {
  residential: 'Residencial',
  business: 'Empresarial',
  other: 'Otro',
}

export const MEDIUM_LABELS: Record<Medium, string> = {
  fiber: 'Fibra',
  radio: 'Radio',
}

/**
 * Planes que se pueden elegir al asignar o cambiar de plan. El plan que el cliente ya tiene se
 * mantiene en la lista aunque esté descontinuado u oculto, para que el selector lo muestre.
 */
export function offeredPlans<T extends { id: string; status?: PlanStatus | null }>(
  plans: T[], opts: { isAdmin: boolean; keepId?: string | null },
): T[] {
  return plans.filter((p) => {
    if (opts.keepId && p.id === opts.keepId) return true
    const status = p.status ?? 'active'
    if (status === 'discontinued') return false
    if (status === 'hidden') return opts.isAdmin
    return true
  })
}

/** Tasa de impuesto efectiva de un ítem: la propia o, si no tiene, la global. */
export function effectiveTaxRate(item: { tax_rate?: number | null }, globalRate: number): number {
  return item.tax_rate === null || item.tax_rate === undefined ? globalRate : Number(item.tax_rate)
}
