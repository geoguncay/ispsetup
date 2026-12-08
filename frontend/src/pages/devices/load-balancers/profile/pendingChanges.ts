import type { LoadBalancer, WanLink } from './types'

/** Firma comparable de la configuración; ignora los nombres, que no afectan al equipo. */
function signature(algorithm: string, links: WanLink[], network: unknown): string {
  return JSON.stringify({
    algorithm,
    network: network ?? null,
    links: links.map((l) => {
      const mode = l.mode ?? 'static'
      return {
        interface: l.interface, mode, weight: l.weight, priority: l.priority,
        gateway: mode === 'static' ? l.gateway : null, address: l.address ?? null,
      }
    }),
  })
}

/** true si la configuración guardada difiere de la última aplicada con éxito en el equipo. */
export function hasPendingChanges(lb: LoadBalancer): boolean {
  const applied = lb.last_applied_config
  if (!applied) return !!lb.network_config
  return signature(lb.algorithm, lb.wan_links ?? [], lb.network_config) !==
    signature(applied.algorithm, applied.wan_links, applied.network_config)
}
