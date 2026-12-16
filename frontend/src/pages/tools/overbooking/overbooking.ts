/**
 * Sobreventa (overbooking): relación entre lo vendido y la capacidad de salida, reparto en hora
 * pico y cuántos clientes más caben con una relación objetivo.
 *
 * Velocidades en Mbps. Se calcula por separado para descarga y subida.
 */

export interface PlanRow {
  id: string
  name: string
  downMbps: number
  upMbps: number
  clients: number
}

export interface DirectionResult {
  capacity: number
  sold: number
  /** Relación 1:N (vendido / capacidad). */
  ratio: number
  /** Demanda en hora pico: lo vendido × simultaneidad. */
  peakDemand: number
  /** Uso de la salida en hora pico (puede pasar de 1). */
  utilization: number
  /** Por plan: Mbps que recibe cada cliente activo en hora pico y % de su plan. */
  perPlan: Array<{ id: string; mbps: number; percent: number }>
  /** Clientes más que caben de cada plan sin superar la relación objetivo. */
  headroom: Array<{ id: string; extra: number }>
}

/**
 * Reparto justo (water-filling): la capacidad se divide en partes iguales entre los clientes
 * activos; quien necesita menos que su parte se queda con su plan y el sobrante se reparte.
 */
export function fairShare(capacity: number, groups: Array<{ id: string; speed: number; active: number }>) {
  const result = new Map<string, number>()
  let remaining = capacity
  let pending = groups.filter((g) => g.active > 0 && g.speed > 0).sort((a, b) => a.speed - b.speed)
  while (pending.length) {
    const users = pending.reduce((n, g) => n + g.active, 0)
    const share = remaining / users
    const satisfied = pending.filter((g) => g.speed <= share)
    if (!satisfied.length) {
      for (const g of pending) result.set(g.id, share)
      break
    }
    for (const g of satisfied) {
      result.set(g.id, g.speed)
      remaining -= g.speed * g.active
    }
    pending = pending.filter((g) => g.speed > share)
  }
  return result
}

export function analyze(
  rows: PlanRow[],
  direction: 'down' | 'up',
  capacity: number,
  concurrency: number,
  targetRatio: number,
): DirectionResult {
  const speed = (r: PlanRow) => (direction === 'down' ? r.downMbps : r.upMbps)
  const sold = rows.reduce((sum, r) => sum + speed(r) * r.clients, 0)
  const c = Math.min(Math.max(concurrency, 0), 1)
  const peakDemand = sold * c
  const shares = fairShare(capacity, rows.map((r) => ({ id: r.id, speed: speed(r), active: r.clients * c })))
  return {
    capacity,
    sold,
    ratio: capacity > 0 ? sold / capacity : Infinity,
    peakDemand,
    utilization: capacity > 0 ? peakDemand / capacity : Infinity,
    perPlan: rows.map((r) => {
      const mbps = shares.get(r.id) ?? speed(r)
      return { id: r.id, mbps, percent: speed(r) > 0 ? Math.min(100, (mbps / speed(r)) * 100) : 100 }
    }),
    headroom: rows.map((r) => ({
      id: r.id,
      extra: speed(r) > 0 ? Math.max(0, Math.floor((capacity * targetRatio - sold) / speed(r))) : 0,
    })),
  }
}

/** Capacidad necesaria para no pasar de la relación objetivo. */
export const capacityForRatio = (sold: number, targetRatio: number) => (targetRatio > 0 ? sold / targetRatio : Infinity)
