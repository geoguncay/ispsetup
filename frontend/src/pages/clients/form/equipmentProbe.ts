import type { EquipmentProbeResult } from '@/services/clientEquipment'
import type { InventoryItemOption, SelectedInventoryItem } from './schema'
import { findSlot, itemMatchesSlot } from './equipmentKits'

/** Un modelo más corto que esto (p. ej. "M5") coincidiría con casi cualquier descripción. */
const MIN_MODEL_LENGTH = 4

/** Artículo del inventario cuyo modelo aparece en la descripción SNMP (p. ej. "NanoStation M5"). */
export function findModelMatch(
  sysDescr: string | null,
  item: SelectedInventoryItem,
  inventoryItems: InventoryItemOption[],
): InventoryItemOption | undefined {
  if (!sysDescr) return undefined
  const text = sysDescr.toLowerCase()
  const slot = findSlot(item.slot)
  const matching = inventoryItems.filter((it) => itemMatchesSlot(it, slot))
  const pool = matching.length > 0 ? matching : inventoryItems
  return pool.find((it) => {
    const model = it.model?.trim().toLowerCase() ?? ''
    return model.length >= MIN_MODEL_LENGTH && text.includes(model)
  })
}

/**
 * Cambios que aplica el sondeo a una fila de equipo. Solo rellena lo que está vacío:
 * nunca pisa lo que el usuario ya escribió o eligió.
 */
export function probePatch(
  item: SelectedInventoryItem,
  result: EquipmentProbeResult,
  inventoryItems: InventoryItemOption[],
): Partial<SelectedInventoryItem> {
  const patch: Partial<SelectedInventoryItem> = {}
  if (!result.reachable) return patch

  patch.snmp_enabled = true
  if (!item.mac.trim() && result.mac_address) patch.mac = result.mac_address
  if (!item.notes.trim() && result.sys_name) patch.notes = `SNMP: ${result.sys_name}`
  if (!item.inventory_item_id) {
    const match = findModelMatch(result.sys_descr, item, inventoryItems)
    if (match) {
      patch.inventory_item_id = match.id
      patch.item_name = match.name
      patch.item_code = match.code
    }
  }
  return patch
}
