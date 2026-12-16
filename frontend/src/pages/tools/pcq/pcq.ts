/**
 * Simulación de una cola padre con colas hijas PCQ (queue tree de RouterOS, algoritmo HTB).
 *
 * Reparto, en este orden:
 *  1. Cada cola hija recibe primero su garantizado (limit-at), sin pasar de lo que pide.
 *  2. Lo que sobra de la cola padre se reparte por prioridad (1 = la más alta). Entre colas de la
 *     misma prioridad, en partes iguales; la que necesita menos deja el resto a las demás.
 *  3. Ninguna cola hija pasa de su max-limit.
 *  4. Dentro de cada cola hija, PCQ divide en partes iguales entre los clientes activos, y ninguno
 *     pasa de su pcq-rate (la velocidad del plan).
 *
 * Es un modelo: HTB real reparte el sobrante según el «quantum» de cada cola y en ráfagas cortas,
 * pero en promedio el resultado es este. Velocidades en Mbps.
 */

export interface PcqGroup {
  id: string
  name: string
  /** Clientes con tráfico en ese momento. */
  users: number
  /** Velocidad máxima por cliente (pcq-rate). 0 = sin tope por cliente. */
  pcqRate: number
  /** Lo que pide cada cliente activo. */
  demandPerUser: number
  /** Garantizado de la cola hija (limit-at). 0 = sin garantía. */
  limitAt: number
  /** Tope de la cola hija (max-limit). 0 = sin tope (solo el de la padre). */
  maxLimit: number
  /** 1 (más alta) a 8 (más baja). */
  priority: number
}

export interface GroupResult {
  id: string
  /** Lo que pide la cola hija: clientes × min(demanda, pcq-rate), con su max-limit. */
  demand: number
  guaranteed: number
  allocated: number
  perUser: number
  /** % de lo que pide cada cliente que recibe. */
  satisfaction: number
  /** Qué limita a los clientes de esta cola. */
  limitedBy: 'none' | 'pcq-rate' | 'max-limit' | 'parent'
}

export interface PcqResult {
  parent: number
  used: number
  totalDemand: number
  /** Los limit-at suman más que la cola padre: no se pueden garantizar. */
  overcommitted: boolean
  groups: GroupResult[]
}

const cap = (v: number) => (v > 0 ? v : Infinity)

/** Lo que pide la cola hija según sus clientes y sus topes. */
export function groupDemand(g: PcqGroup): number {
  if (g.users <= 0) return 0
  const perUser = Math.min(Math.max(g.demandPerUser, 0), cap(g.pcqRate))
  return Math.min(g.users * perUser, cap(g.maxLimit))
}

/** Reparte `amount` en partes iguales entre quienes aún piden (water-filling). Devuelve lo asignado. */
function waterFill(amount: number, needs: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>()
  let remaining = amount
  let pending = [...needs.entries()].filter(([, n]) => n > 1e-9)
  while (pending.length && remaining > 1e-9) {
    const share = remaining / pending.length
    const satisfied = pending.filter(([, n]) => n <= share)
    if (!satisfied.length) {
      for (const [id] of pending) out.set(id, (out.get(id) ?? 0) + share)
      break
    }
    for (const [id, n] of satisfied) {
      out.set(id, (out.get(id) ?? 0) + n)
      remaining -= n
    }
    pending = pending.filter(([, n]) => n > share)
  }
  return out
}

export function simulatePcq(parent: number, groups: PcqGroup[]): PcqResult {
  const demand = new Map(groups.map((g) => [g.id, groupDemand(g)]))
  const totalDemand = [...demand.values()].reduce((a, b) => a + b, 0)
  const alloc = new Map<string, number>(groups.map((g) => [g.id, 0]))

  // 1. Garantizado (limit-at), proporcional si no alcanza la cola padre.
  const wantedGuarantee = new Map(groups.map((g) => [g.id, Math.min(demand.get(g.id)!, Math.max(g.limitAt, 0))]))
  const sumLimitAt = groups.reduce((s, g) => s + Math.max(g.limitAt, 0), 0)
  const sumGuarantee = [...wantedGuarantee.values()].reduce((a, b) => a + b, 0)
  const scale = sumGuarantee > parent && sumGuarantee > 0 ? parent / sumGuarantee : 1
  for (const g of groups) alloc.set(g.id, wantedGuarantee.get(g.id)! * scale)
  const guaranteed = new Map(alloc)
  let remaining = Math.max(parent - [...alloc.values()].reduce((a, b) => a + b, 0), 0)

  // 2. Sobrante por prioridad.
  const priorities = [...new Set(groups.map((g) => g.priority))].sort((a, b) => a - b)
  for (const p of priorities) {
    if (remaining <= 1e-9) break
    const needs = new Map(
      groups.filter((g) => g.priority === p).map((g) => [g.id, demand.get(g.id)! - alloc.get(g.id)!]),
    )
    const given = waterFill(remaining, needs)
    for (const [id, v] of given) {
      alloc.set(id, alloc.get(id)! + v)
      remaining -= v
    }
  }

  const results = groups.map((g): GroupResult => {
    const allocated = alloc.get(g.id)!
    const d = demand.get(g.id)!
    const perUser = g.users > 0 ? allocated / g.users : 0
    const wantPerUser = Math.max(g.demandPerUser, 0)
    let limitedBy: GroupResult['limitedBy'] = 'none'
    if (g.users > 0 && wantPerUser > 0) {
      const wantedTotal = g.users * Math.min(wantPerUser, cap(g.pcqRate))
      if (allocated < d - 1e-6) limitedBy = 'parent'
      else if (g.maxLimit > 0 && wantedTotal > g.maxLimit + 1e-6) limitedBy = 'max-limit'
      else if (g.pcqRate > 0 && wantPerUser > g.pcqRate) limitedBy = 'pcq-rate'
    }
    return {
      id: g.id,
      demand: d,
      guaranteed: guaranteed.get(g.id)!,
      allocated,
      perUser,
      satisfaction: wantPerUser > 0 ? Math.min(100, (perUser / wantPerUser) * 100) : 100,
      limitedBy,
    }
  })

  return {
    parent,
    used: [...alloc.values()].reduce((a, b) => a + b, 0),
    totalDemand,
    overcommitted: sumLimitAt > parent,
    groups: results,
  }
}

/** Velocidad por cliente de una cola según cuántos clientes activos tenga (el resto igual). */
export function perUserCurve(parent: number, groups: PcqGroup[], groupId: string, maxUsers: number, points = 40) {
  const step = Math.max(1, Math.ceil(maxUsers / points))
  const out: { users: number; perUser: number }[] = []
  for (let u = 1; u <= maxUsers; u += step) {
    const r = simulatePcq(parent, groups.map((g) => (g.id === groupId ? { ...g, users: u } : g)))
    out.push({ users: u, perUser: r.groups.find((g) => g.id === groupId)!.perUser })
  }
  if (out[out.length - 1]?.users !== maxUsers && maxUsers > 0) {
    const r = simulatePcq(parent, groups.map((g) => (g.id === groupId ? { ...g, users: maxUsers } : g)))
    out.push({ users: maxUsers, perUser: r.groups.find((g) => g.id === groupId)!.perUser })
  }
  return out
}

/** Clientes activos de una cola a partir de los cuales cada uno recibe menos que su pcq-rate. */
export function degradationPoint(parent: number, groups: PcqGroup[], groupId: string, limit = 5000): number | null {
  const g = groups.find((x) => x.id === groupId)
  if (!g) return null
  const target = Math.min(Math.max(g.demandPerUser, 0), cap(g.pcqRate))
  if (!Number.isFinite(target) || target <= 0) return null
  let lo = 1
  let hi = limit
  const perUser = (u: number) => simulatePcq(parent, groups.map((x) => (x.id === groupId ? { ...x, users: u } : x))).groups.find((x) => x.id === groupId)!.perUser
  if (perUser(hi) >= target - 1e-6) return null
  if (perUser(lo) < target - 1e-6) return 1
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (perUser(mid) >= target - 1e-6) lo = mid
    else hi = mid
  }
  return hi
}

const slug = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'cola'

/** Script RouterOS del árbol simulado, para una dirección. */
export function pcqTreeScript(parentName: string, parent: number, groups: PcqGroup[], direction: 'download' | 'upload'): string {
  const classifier = direction === 'download' ? 'dst-address' : 'src-address'
  const listKey = direction === 'download' ? 'dst-address-list' : 'src-address-list'
  const parentId = `${slug(parentName)}_${direction}`
  const m = (mbps: number) => (mbps > 0 ? `${Math.round(mbps * 1000)}k` : '0')
  const lines = [
    `# Árbol PCQ (${direction === 'download' ? 'descarga' : 'subida'}): cola padre ${m(parent)} y una cola hija por grupo.`,
    '# Cada grupo marca sus paquetes por address-list (carga las IPs de sus clientes en la lista del mismo nombre).',
    '/queue type',
  ]
  for (const g of groups) lines.push(`add name=${slug(g.name)}_${direction} kind=pcq pcq-classifier=${classifier} pcq-rate=${m(g.pcqRate)}`)
  lines.push('/ip firewall mangle')
  for (const g of groups) {
    lines.push(`add chain=forward ${listKey}=${slug(g.name)} action=mark-packet new-packet-mark=${slug(g.name)}_${direction} passthrough=no comment="${g.name} ${direction}"`)
  }
  lines.push('/queue tree', `add name=${parentId} parent=global max-limit=${m(parent)}`)
  for (const g of groups) {
    lines.push(
      `add name=${slug(g.name)}_${direction} parent=${parentId} packet-mark=${slug(g.name)}_${direction} queue=${slug(g.name)}_${direction}` +
      ` limit-at=${m(g.limitAt)} max-limit=${m(g.maxLimit)} priority=${Math.min(8, Math.max(1, Math.round(g.priority)))}`,
    )
  }
  return lines.join('\n')
}
