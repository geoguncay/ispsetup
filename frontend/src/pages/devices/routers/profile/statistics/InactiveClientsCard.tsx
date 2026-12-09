import { useNavigate } from 'react-router-dom'
import { UserX } from 'lucide-react'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import { formatMoney } from '@/pages/dashboard/format'
import type { CommercialStats } from './statsTypes'

/** Clientes activos que no usaron el servicio en el periodo: riesgo de baja. */
export function InactiveClientsCard({ inactive, periodLabel }: { inactive: CommercialStats['inactive'] | undefined; periodLabel: string }) {
  const navigate = useNavigate()
  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <UserX className="h-4 w-4 text-brand-400" /> Clientes sin uso · {periodLabel}
        </h3>
        {inactive?.reliable && inactive.total > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {inactive.total} cliente{inactive.total === 1 ? '' : 's'} activos casi sin tráfico · {formatMoney(inactive.monthly_revenue)} al mes en riesgo.
          </p>
        )}
      </div>

      {!inactive?.reliable ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          No se puede saber quién no usa el servicio mientras el router no registre tráfico por cliente.
        </p>
      ) : inactive.clients.length === 0 ? (
        <p className="py-8 text-center text-xs text-emerald-400">Todos los clientes activos usaron el servicio.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Cliente</th><th>Plan</th><th>Consumo</th></tr></thead>
            <tbody>
              {inactive.clients.map((client) => (
                <tr key={client.client_id} onClick={() => navigate(`/clients/${client.client_id}`)} className="cursor-pointer hover:bg-secondary/40 transition-colors">
                  <td className="text-sm font-semibold text-foreground">{client.name}</td>
                  <td className="text-xs text-muted-foreground">{client.plan_name ?? 'Sin plan'}{client.price ? ` · ${formatMoney(client.price)}` : ''}</td>
                  <td className="font-mono text-xs text-muted-foreground">{formatBytes(client.total_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {inactive.total > inactive.clients.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">Mostrando {inactive.clients.length} de {inactive.total}, ordenados por mensualidad.</p>
          )}
        </div>
      )}
    </section>
  )
}
