import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { Empty, Section } from '../stats/chartKit'
import { money } from './types'
import type { BillingSummary } from './types'

const KIND_LABELS: Record<string, string> = {
  plan: 'Mensual', service: 'Mensual', proration: 'Prorrateo', one_time: 'Pago único', adjustment: 'Ajuste', manual: 'Manual',
  reconnection: 'Reconexión',
}

/** Próxima factura con el mismo desglose que usará la generación real (plan, servicios, cargos únicos, impuesto). */
export function NextInvoiceCard({ next, stopped }: { next: BillingSummary['next_invoice']; stopped: boolean }) {
  const dateFormat = useDateFormat()
  return (
    <Section
      title="Próxima factura"
      subtitle={next
        ? `Periodo ${next.period} · emisión ${formatDate(next.issue_date, dateFormat)} · vence ${formatDate(next.due_date, dateFormat)}`
        : undefined}
    >
      {!next ? (
        <Empty>
          {stopped
            ? 'Facturación detenida: el cliente está suspendido y tiene activado «Detener la facturación si está suspendido». Se reanuda al reactivarlo.'
            : 'El cliente no tiene un plan activo: no se le generará factura.'}
        </Empty>
      ) : (
        <div className="space-y-3 text-xs">
          <ul className="divide-y divide-border/30">
            {next.items.map((item, index) => (
              <li key={index} className="flex items-center justify-between gap-3 py-2">
                <span className="text-foreground">
                  {item.description}
                  <span className="ml-2 rounded border border-border px-1.5 py-0.5 text-[9px] uppercase text-muted-foreground">
                    {KIND_LABELS[item.kind] ?? item.kind}
                  </span>
                  {!!item.discount_amount && (
                    <span className="block text-[11px] text-emerald-400">
                      Descuento {item.discount_label ? `${item.discount_label} ` : ''}−{money(item.discount_amount)}
                    </span>
                  )}
                </span>
                <span className="text-right font-mono font-semibold text-foreground">
                  {!!item.discount_amount && (
                    <span className="block text-[11px] font-normal text-muted-foreground line-through">
                      {money(item.amount + item.discount_amount)}
                    </span>
                  )}
                  {money(item.amount)}
                </span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-border pt-2">
            <div className="flex justify-between text-muted-foreground"><dt>Subtotal</dt><dd className="font-mono">{money(next.subtotal)}</dd></div>
            <div className="flex justify-between text-muted-foreground"><dt>Impuesto</dt><dd className="font-mono">{money(next.tax)}</dd></div>
            <div className="flex justify-between pt-1 text-sm font-bold text-foreground">
              <dt>Total{next.is_prorated ? ' (prorrateado)' : ''}</dt>
              <dd className="font-mono text-brand-400">{money(next.amount)}</dd>
            </div>
          </dl>
          <p className="text-[11px] text-muted-foreground">
            Los cargos de pago único se cobran una sola vez en esta factura. Si el cliente tiene saldo a favor y
            usa crédito automático, se descontará al emitirla.
          </p>
        </div>
      )}
    </Section>
  )
}
