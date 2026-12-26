import { X, Package, Plus } from 'lucide-react'
import type { ClientFormCtx } from '../useClientForm'
import { EQUIPMENT_KITS, OTHER_SLOT, findSlot, itemMatchesSlot, newKitItem } from '../equipmentKits'
import type { SelectedInventoryItem } from '../schema'
import type { EquipmentProbeResult } from '@/services/clientEquipment'
import { EquipmentProbeButton } from '../EquipmentProbeButton'
import { InventoryItemDetails } from '../InventoryItemDetails'
import { probePatch } from '../equipmentProbe'

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/
const looksLikeIp = (value: string) => IPV4.test(value) || value.includes(':')

/** Paso 3: equipos del inventario asignados al cliente, con el kit sugerido según el medio. */
export function StepEquipment({ ctx }: { ctx: ClientFormCtx }) {
  const { inventoryItems, selectedInventoryItems, setSelectedInventoryItems, watch } = ctx

  const medium = watch('medium')
  const accessMethod = watch('access_method')
  const kit = medium === 'radio' || medium === 'fiber' ? EQUIPMENT_KITS[medium] : null
  const clientIp = watch('ip')
  const pppoeUser = watch('ppp_username')

  const update = (index: number, patch: Partial<SelectedInventoryItem>) =>
    setSelectedInventoryItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  const remove = (index: number) => setSelectedInventoryItems((prev) => prev.filter((_, i) => i !== index))

  const add = (label: string) => setSelectedInventoryItems((prev) => [...prev, newKitItem(label)])

  /** Aplica el resultado del sondeo SNMP solo a los campos que la fila tiene vacíos. */
  const applyProbe = (index: number, result: EquipmentProbeResult) =>
    setSelectedInventoryItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...probePatch(item, result, inventoryItems) } : item)),
    )

  const chooseItem = (index: number, inventoryItemId: string) => {
    const found = inventoryItems.find((it) => it.id === inventoryItemId)
    update(index, {
      inventory_item_id: inventoryItemId,
      item_name: found?.name ?? '',
      item_code: found?.code ?? '',
    })
  }

  const addable = [...(kit?.optional ?? []), OTHER_SLOT]

  return (
    <div className="space-y-5 max-w-3xl mx-auto py-4 animate-fade-in">
      <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
        <Package className="w-4 h-4" /> Equipos del cliente
      </div>

      <div className="space-y-3">
        {selectedInventoryItems.map((item, index) => {
          const slot = findSlot(item.slot)
          const matching = inventoryItems.filter((it) => itemMatchesSlot(it, slot))
          // Sin artículos de esa categoría en el inventario se ofrece todo, para no bloquear el registro.
          const options = matching.length > 0 ? matching : inventoryItems
          const isDraft = !item.inventory_item_id
          const ipInvalid = !item.uses_client_ip && item.ip_address.trim() !== '' && !looksLikeIp(item.ip_address.trim())
          return (
            <div
              key={index}
              className={`glass-card p-4 space-y-3 bg-secondary/10 ${isDraft ? 'border border-dashed border-brand-500/40' : 'border border-border/60'}`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-brand-400 uppercase tracking-wider">
                  {item.slot || 'Equipo'}
                  {isDraft && <span className="ml-2 normal-case font-normal text-muted-foreground">opcional</span>}
                </span>
                <button
                  type="button"
                  onClick={() => remove(index)}
                  className="p-1 text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                  title="Quitar equipo"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <EquipmentProbeButton
                ip={item.uses_client_ip ? (clientIp ?? '') : item.ip_address}
                onResult={(result) => applyProbe(index, result)}
              />

              <div className="sm:grid grid-cols-1 gap-4 grid-flow-col-dense">
                <select
                  value={item.inventory_item_id}
                  onChange={(e) => chooseItem(index, e.target.value)}
                  className="input-field text-xs cursor-pointer font-sans w-full"
                >
                  <option value="">-- Seleccionar artículo del inventario --</option>
                  {options.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} ({it.code}){it.model ? ` — ${it.model}` : ''} · Stock: {it.quantity}
                    </option>
                  ))}
                </select>

                <div className="space-y-2">
                  {accessMethod === 'static' ? (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={item.uses_client_ip}
                        onChange={(e) => update(index, { uses_client_ip: e.target.checked })}
                      />
                      Usa la IP de la conexión del cliente{clientIp ? ` (${clientIp})` : ''}
                    </label>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Conexión PPPoE{pppoeUser ? ` · usuario ${pppoeUser}` : ''}: la IP de la conexión la asigna el router;
                      aquí puedes anotar la IP propia del equipo (gestión), si la tiene.
                    </p>
                  )}

                  <label
                    className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none"
                    title="Lee señal, ruido, CCQ y tasas del equipo periódicamente (intervalo en Ajustes → Integraciones). El equipo debe tener SNMP activo con la community configurada en Ajustes → Integraciones."
                  >
                    <input
                      type="checkbox"
                      checked={item.snmp_enabled}
                      onChange={(e) => update(index, { snmp_enabled: e.target.checked })}
                    />
                    Monitorear por SNMP (señal, CCQ, tasas)
                  </label>
                </div>
              </div>
              
              <InventoryItemDetails
                item={item}
                article={inventoryItems.find((it) => it.id === item.inventory_item_id)}
              />

              {matching.length === 0 && slot.keywords.length > 0 && (
                <p className="text-[11px] text-amber-500">
                  No hay artículos de tipo "{slot.label}" en el inventario; se muestran todos.
                </p>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="text-[10px] text-muted-foreground font-semibold uppercase">Cantidad</label>
                  <input
                    type="number"
                    min={1}
                    value={item.quantity}
                    onChange={(e) => update(index, { quantity: Math.max(1, Number(e.target.value) || 1) })}
                    className="input-field text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-muted-foreground font-semibold uppercase">N° Serie</label>
                  <input
                    type="text"
                    value={item.serial_number}
                    onChange={(e) => update(index, { serial_number: e.target.value })}
                    className="input-field text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-muted-foreground font-semibold uppercase">MAC</label>
                  <input
                    type="text"
                    maxLength={17}
                    placeholder="AA:BB:CC:DD:EE:FF"
                    value={item.mac}
                    onChange={(e) => update(index, { mac: e.target.value })}
                    className="input-field text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-muted-foreground font-semibold uppercase">IP del equipo</label>
                  <input
                    type="text"
                    placeholder="192.168.1.1"
                    value={item.uses_client_ip ? (clientIp ?? '') : item.ip_address}
                    disabled={item.uses_client_ip}
                    onChange={(e) => update(index, { ip_address: e.target.value })}
                    className={`input-field text-xs font-mono disabled:opacity-60 ${ipInvalid ? 'border-destructive' : ''}`}
                  />
                </div>
              </div>

              {ipInvalid && <p className="text-[11px] text-destructive">La IP no tiene un formato válido.</p>}




              <input
                type="text"
                placeholder="Notas"
                value={item.notes}
                onChange={(e) => update(index, { notes: e.target.value })}
                className="input-field text-xs"
              />
            </div>
          )
        })}

        {selectedInventoryItems.length === 0 && (
          <p className="text-xs text-muted-foreground italic font-sans">No hay equipos asignados a este cliente.</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Añadir:</span>
        {addable.map((slot) => (
          <button
            key={slot.label}
            type="button"
            onClick={() => add(slot.label)}
            className="btn-secondary text-xs px-2.5 py-1.5 flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {slot.label}
          </button>
        ))}
      </div>
    </div>
  )
}
