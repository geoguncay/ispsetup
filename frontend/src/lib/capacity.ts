/**
 * Capacidades de enlace (Mbps o Gbps) para formularios de equipos.
 */
export type CapacityUnit = 'Gbps' | 'Mbps'

/** Convierte Mbps a un valor editable con su unidad (Gbps si es múltiplo exacto de 100 Mbps). */
export function mbpsToCapacity(mbps: number | null | undefined, fallbackValue = ''): { value: string; unit: CapacityUnit } {
  if (!mbps || mbps <= 0) return { value: fallbackValue, unit: 'Gbps' }
  if (mbps >= 1000 && mbps % 100 === 0) return { value: String(mbps / 1000), unit: 'Gbps' }
  return { value: String(mbps), unit: 'Mbps' }
}

/** Texto legible de una velocidad de enlace en Mbps. */
export function formatLinkSpeed(mbps: number): string {
  return mbps >= 1000 ? `${Number((mbps / 1000).toFixed(2))} Gbps` : `${mbps} Mbps`
}

/** Valor editado con su unidad a Mbps (0 si no es válido). */
export function capacityToMbps(raw: string, unit: CapacityUnit): number {
  const parsed = parseFloat(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.round(unit === 'Gbps' ? parsed * 1000 : parsed)
}
