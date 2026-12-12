import { Server, User } from 'lucide-react'
import type { ClientCompare, CompareGroup, CompareMetric } from './types'
import { fmtMs, fmtPct } from './chartTheme'
import { Section } from './chartKit'

const ROWS: Array<{ key: CompareMetric; label: string; fmt: (v: number) => string }> = [
  { key: 'availability_pct', label: 'Disponibilidad', fmt: (v) => fmtPct(v, 2) },
  { key: 'latency_avg_ms', label: 'Latencia media', fmt: (v) => fmtMs(v) },
  { key: 'packet_loss_avg_pct', label: 'Pérdida de paquetes', fmt: (v) => fmtPct(v, 1) },
  { key: 'signal_avg_dbm', label: 'Señal media', fmt: (v) => `${Math.round(v)} dBm` },
  { key: 'health_score', label: 'Puntaje de salud', fmt: (v) => String(Math.round(v)) },
]

function groupLabel(kind: 'router' | 'plan', g: CompareGroup | null) {
  const prefix = kind === 'router' ? 'Router' : 'Plan'
  if (!g) return prefix
  return g.name.toLowerCase().startsWith(prefix.toLowerCase()) ? g.name : `${prefix} ${g.name}`
}

function GroupCell({ group, row }: { group: CompareGroup | null; row: (typeof ROWS)[number] }) {
  const m = group?.metrics[row.key]
  if (!group) return <span className="text-muted-foreground">—</span>
  if (!m || m.median == null) return <span className="text-muted-foreground">Sin datos</span>
  const better = Math.round(((m.pct_peers_better ?? 0) * m.clients) / 100)
  return (
    <span>
      <span className="font-mono text-foreground">{row.fmt(m.median)}</span>
      <span className="ml-1.5 text-[11px] text-muted-foreground">
        {m.clients} cliente{m.clients === 1 ? '' : 's'}
        {better > 0 && ` · ${better} con mejor valor`}
      </span>
    </span>
  )
}

/** El cliente frente a la mediana de los demás clientes de su router y de su plan. */
export function CompareSection({ compare }: { compare: ClientCompare | undefined }) {
  if (!compare) return null
  const { router, plan, client, findings } = compare
  return (
    <Section
      title="Comparación"
      subtitle="Mediana del resto de clientes de su router y de su plan en el mismo periodo, y cuántos tienen mejor valor que este cliente. Sirve para saber si un problema es del cliente o del nodo."
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <th className="py-1.5 pr-4 font-semibold">Indicador</th>
              <th className="py-1.5 pr-4 font-semibold">Este cliente</th>
              <th className="py-1.5 pr-4 font-semibold">{groupLabel('router', router)}</th>
              <th className="py-1.5 font-semibold">{groupLabel('plan', plan)}</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.key} className="border-t border-border/50">
                <td className="py-2 pr-4 text-foreground">{row.label}</td>
                <td className="py-2 pr-4 font-mono font-semibold text-foreground">
                  {client[row.key] == null ? <span className="font-sans font-normal text-muted-foreground">Sin datos</span>
                    : row.fmt(client[row.key]!)}
                </td>
                <td className="py-2 pr-4"><GroupCell group={router} row={row} /></td>
                <td className="py-2"><GroupCell group={plan} row={row} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {findings.length > 0 ? (
        <ul className="space-y-1.5">
          {findings.map((f) => {
            const Icon = f.scope === 'node' ? Server : User
            return (
              <li key={f.metric} className="flex items-start gap-2 text-xs">
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" aria-hidden />
                <span className="shrink-0 font-semibold text-foreground">{f.scope === 'node' ? 'Nodo:' : 'Cliente:'}</span>
                <span className="text-muted-foreground">{f.message}</span>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Sin diferencias notables con el resto de su router.</p>
      )}
    </Section>
  )
}
