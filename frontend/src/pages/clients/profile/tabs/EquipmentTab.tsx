import type { ClientResponse } from '@/types/api'
import { Package } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { EquipmentSnmpPanel } from '../EquipmentSnmpPanel'

/** Equipos del inventario asignados al cliente (ONU, antena, router, etc.). */
export function EquipmentTab({ client }: { client: ClientResponse }) {
  const dateFormat = useDateFormat()
  const items: any[] = client.inventory_items ?? []

  if (items.length === 0) {
    return (
      <div className="glass-card flex flex-col items-center justify-center p-10 text-center text-muted-foreground">
        <Package className="mb-3 h-10 w-10 text-muted-foreground/30" />
        <p className="text-sm">Este cliente no tiene equipos asignados.</p>
        <p className="mt-1 text-xs">Puedes asignarlos desde "Editar Cliente".</p>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="glass-card p-2 overflow-x-auto">
        <table className="data-table text-xs">
          <thead>
            <tr>
              <th>Equipo</th>
              <th>Código</th>
              <th>Modelo</th>
              <th>Categoría</th>
              <th>Cant.</th>
              <th>Serie</th>
              <th>MAC</th>
              <th>IP</th>
              <th>SNMP</th>
              <th>Asignado</th>
              <th>Notas</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td className="font-semibold text-foreground text-sm">{it.item_name ?? '—'}</td>
                <td className="font-mono">{it.item_code ?? '—'}</td>
                <td>{it.item_model ?? '—'}</td>
                <td>{it.item_category ?? '—'}</td>
                <td className="font-mono">{it.quantity}</td>
                <td className="font-mono">{it.serial_number ?? '—'}</td>
                <td className="font-mono">{it.mac ?? '—'}</td>
                <td className="font-mono">
                  {it.ip_address ?? '—'}
                  {it.uses_client_ip && <span className="ml-1.5 text-[10px] font-sans text-muted-foreground">(conexión)</span>}
                </td>
                <td>
                  {it.snmp_enabled
                    ? <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-brand-500/10 text-brand-400 border border-brand-500/20">Sí</span>
                    : <span className="text-muted-foreground">—</span>}
                </td>
                <td className="font-mono text-muted-foreground">{formatDate(it.assigned_at, dateFormat)}</td>
                <td className="text-muted-foreground max-w-xs truncate" title={it.notes ?? ''}>{it.notes ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {items.some((it) => it.snmp_enabled) && <EquipmentSnmpPanel clientId={client.id} />}
    </div>
  )
}
