import type { InventoryItemOption, SelectedInventoryItem } from './schema'

/** Un puesto del kit de equipos (Antena, ONU, Router...) y las palabras que lo identifican en el inventario. */
export interface KitSlot {
  label: string
  keywords: string[]
}

const ROUTER: KitSlot = { label: 'Router', keywords: ['router', 'wifi', 'wi-fi'] }
const SWITCH: KitSlot = { label: 'Switch / PoE', keywords: ['switch', 'poe'] }
const BRIDGE: KitSlot = { label: 'Bridge', keywords: ['bridge', 'puente'] }

/** Equipo principal sugerido por medio (opcional) y otros equipos que se pueden añadir con un clic. */
export const EQUIPMENT_KITS: Record<'radio' | 'fiber', { main: KitSlot; optional: KitSlot[] }> = {
  radio: {
    main: { label: 'Antena', keywords: ['antena', 'cpe', 'radio'] },
    optional: [ROUTER, SWITCH],
  },
  fiber: {
    main: { label: 'ONU', keywords: ['onu', 'ont'] },
    optional: [ROUTER, BRIDGE],
  },
}

/** Puesto libre para cualquier otro equipo del inventario. */
export const OTHER_SLOT: KitSlot = { label: 'Otro equipo', keywords: [] }

const ALL_SLOTS: KitSlot[] = [
  ...Object.values(EQUIPMENT_KITS).flatMap((kit) => [kit.main, ...kit.optional]),
  OTHER_SLOT,
]

export function findSlot(label: string): KitSlot {
  return ALL_SLOTS.find((slot) => slot.label === label) ?? OTHER_SLOT
}

/** ¿El artículo del inventario corresponde a este puesto? Se compara con su categoría y su nombre. */
export function itemMatchesSlot(item: InventoryItemOption, slot: KitSlot): boolean {
  if (slot.keywords.length === 0) return true
  const haystack = `${item.category ?? ''} ${item.name}`.toLowerCase()
  return slot.keywords.some((keyword) => haystack.includes(keyword))
}

/** Fila vacía del kit: se muestra como sugerencia y no se guarda hasta elegir un artículo. */
export function newKitItem(slotLabel: string): SelectedInventoryItem {
  return {
    inventory_item_id: '',
    item_name: '',
    item_code: '',
    slot: slotLabel,
    quantity: 1,
    serial_number: '',
    mac: '',
    ip_address: '',
    uses_client_ip: false,
    snmp_enabled: false,
    notes: '',
  }
}
