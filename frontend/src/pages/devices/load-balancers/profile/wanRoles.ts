import type { WanLink } from './types'

/** Etiqueta de reparto de cada WAN: peso y participación (PCC) o rol y prioridad (Failover). */
export function wanRoleLabels(algorithm: 'pcc' | 'failover', links: WanLink[]): string[] {
  if (algorithm === 'pcc') {
    const total = links.reduce((acc, l) => acc + Math.max(1, l.weight), 0)
    return links.map((l) => `Peso ${l.weight} · ~${Math.round((Math.max(1, l.weight) / total) * 100)}%`)
  }
  const order = links
    .map((link, index) => ({ link, index }))
    .sort((a, b) => a.link.priority - b.link.priority)
  const labels: string[] = []
  order.forEach(({ link, index }, position) => {
    const role = position === 0 ? 'Principal' : `Respaldo ${position}`
    labels[index] = `${role} · prioridad ${link.priority}`
  })
  return labels
}
