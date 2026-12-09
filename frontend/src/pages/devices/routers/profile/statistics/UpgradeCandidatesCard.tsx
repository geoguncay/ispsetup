import { useNavigate } from 'react-router-dom'
import { TrendingUp } from 'lucide-react'
import { formatMoney } from '@/pages/dashboard/format'
import type { CommercialStats } from './statsTypes'

interface UpgradeCandidatesCardProps {
  pressure: CommercialStats['pressure'] | undefined
  periodLabel: string
}

/** Clientes que usan su plan casi al tope varias horas: candidatos a ofrecerles uno mayor. */
export function UpgradeCandidatesCard({ pressure, periodLabel }: UpgradeCandidatesCardProps) {
  const navigate = useNavigate()
  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <TrendingUp className="h-4 w-4 text-brand-400" /> Candidatos a un plan mayor · {periodLabel}
        </h3>
        <p className="text-[11px] text-muted-foreground">Clientes que pasan varias horas usando al menos el 70 % de su velocidad contratada.</p>
      </div>

      {!pressure?.ready ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Aún no hay consumo por hora calculado para medirlo.</p>
      ) : pressure.clients.length === 0 ? (
        <p className="py-8 text-center text-xs text-emerald-400">Ningún cliente está al tope de su plan en este periodo.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr><th>Cliente</th><th>Plan</th><th>Horas al tope</th><th>Pico</th><th>Oferta</th></tr>
            </thead>
            <tbody>
              {pressure.clients.map((client) => (
                <tr key={client.client_id} onClick={() => navigate(`/clients/${client.client_id}`)} className="cursor-pointer hover:bg-secondary/40 transition-colors">
                  <td className="text-sm font-semibold text-foreground">{client.name}</td>
                  <td className="text-xs text-muted-foreground">{client.plan_name}</td>
                  <td className="font-mono text-xs text-foreground">{client.saturated_hours} de {client.active_hours}</td>
                  <td className="font-mono text-xs text-muted-foreground">{client.peak_down_mbps} / {client.plan_down_mbps} Mbps</td>
                  <td className="text-xs">
                    {client.upgrade_plan
                      ? <span className="text-emerald-400">{client.upgrade_plan.name} (+{formatMoney(client.upgrade_plan.extra)})</span>
                      : <span className="text-muted-foreground">Ya tiene el mayor</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(pressure.total ?? 0) > pressure.clients.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">Mostrando {pressure.clients.length} de {pressure.total}.</p>
          )}
        </div>
      )}
    </section>
  )
}
