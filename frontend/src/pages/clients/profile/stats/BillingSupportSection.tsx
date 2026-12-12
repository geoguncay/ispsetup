import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import type { ClientStats } from './types'
import { fmtMoney, fmtPct } from './chartTheme'
import { Section, StatTile } from './chartKit'

const METHOD_LABELS: Record<string, string> = { cash: 'Efectivo', transfer: 'Transferencia', card: 'Tarjeta', deposit: 'Depósito' }
const STATUS_LABELS: Record<string, string> = { open: 'abiertos', in_progress: 'en curso', resolved: 'resueltos', closed: 'cerrados' }
const PRIORITY_LABELS: Record<string, string> = { high: 'alta', medium: 'media', low: 'baja' }

function breakdown(counts: Record<string, number>, labels: Record<string, string>) {
  const parts = Object.entries(counts).map(([k, n]) => `${n} ${labels[k] ?? k}`)
  return parts.length ? parts.join(' · ') : undefined
}

/** Facturación (puntualidad, deuda, ingreso) y soporte (tickets, suspensiones) del periodo. */
export function BillingSupportSection({ stats }: { stats: ClientStats }) {
  const dateFormat = useDateFormat()
  const { billing: b, support: s } = stats
  const months = b.months_as_client
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Pagos" subtitle="La puntualidad compara la fecha del último pago de cada factura con su vencimiento.">
        <div className="grid grid-cols-2 gap-3">
          <StatTile label="Facturado" value={fmtMoney(b.invoiced_amount)} hint={`${b.invoices_issued} factura${b.invoices_issued === 1 ? '' : 's'} emitida${b.invoices_issued === 1 ? '' : 's'}`} />
          <StatTile label="Pagado" value={fmtMoney(b.paid_amount)} hint={`${b.payments} pago${b.payments === 1 ? '' : 's'}`} />
          <StatTile
            label="Pagos a tiempo"
            value={fmtPct(b.on_time_pct, 0)}
            tone={b.on_time_pct == null ? 'default' : b.on_time_pct >= 90 ? 'good' : b.on_time_pct >= 60 ? 'warn' : 'bad'}
            hint={b.avg_days_late != null ? `Retraso medio ${b.avg_days_late.toString().replace('.', ',')} días` : `${b.invoices_measured} medidas`}
          />
          <StatTile
            label="Deuda vencida"
            value={fmtMoney(b.overdue_debt)}
            tone={b.overdue_debt > 0 ? 'bad' : 'good'}
            hint={b.open_debt > b.overdue_debt ? `Abierta ${fmtMoney(b.open_debt)}` : b.overdue_invoices ? `${b.overdue_invoices} vencida${b.overdue_invoices === 1 ? '' : 's'}` : 'Al día'}
          />
          <StatTile label="Ingreso histórico" value={fmtMoney(b.lifetime_paid)} hint={b.preferred_method ? `Paga sobre todo en ${METHOD_LABELS[b.preferred_method]?.toLowerCase() ?? b.preferred_method}` : undefined} />
          <StatTile
            label="Antigüedad"
            value={months == null ? '—' : months < 12 ? `${months} mes${months === 1 ? '' : 'es'}` : `${Math.floor(months / 12)} a ${months % 12} m`}
            hint={b.client_since ? `Desde ${formatDate(b.client_since, dateFormat)}` : undefined}
          />
        </div>
      </Section>

      <Section title="Soporte" subtitle="Tickets creados y suspensiones dentro del periodo.">
        <div className="grid grid-cols-2 gap-3">
          <StatTile label="Tickets" value={String(s.tickets)} tone={s.tickets === 0 ? 'good' : s.tickets > 2 ? 'warn' : 'default'} hint={breakdown(s.tickets_by_status, STATUS_LABELS)} />
          <StatTile label="Abiertos ahora" value={String(s.open_tickets)} tone={s.open_tickets ? 'warn' : 'default'} hint={breakdown(s.tickets_by_priority, PRIORITY_LABELS) && `Prioridad: ${breakdown(s.tickets_by_priority, PRIORITY_LABELS)}`} />
          <StatTile
            label="Resolución media"
            value={s.avg_resolution_hours == null ? '—' : formatDuration(s.avg_resolution_hours * 3600)}
            hint="Aproximada: hasta la última modificación del ticket"
          />
          <StatTile
            label="Suspensiones"
            value={String(s.suspensions)}
            tone={s.suspensions ? 'warn' : 'default'}
            hint={s.suspended_seconds ? `${formatDuration(s.suspended_seconds)} suspendido` : undefined}
          />
        </div>
        {s.tickets_by_month.length > 1 && (
          <ul className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
            {s.tickets_by_month.map((m) => (
              <li key={m.month} className="rounded border border-border px-2 py-0.5">
                {m.month}: <span className="font-mono text-foreground">{m.count}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}
