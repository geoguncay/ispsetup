import type { LinkState, PortUse } from '../topology'

export const STATE_CLASS: Record<LinkState, string> = {
  up: 'text-emerald-400',
  down: 'text-red-400',
  disabled: 'text-slate-500',
  unknown: 'text-slate-500',
}

export const STATE_LABEL: Record<LinkState, string> = {
  up: 'Activo',
  down: 'Caído',
  disabled: 'Deshabilitado',
  unknown: 'Sin dato',
}

export const PORT_USE_LABEL: Record<PortUse, string> = { wan: 'WAN', lan: 'LAN', free: 'Libre' }
