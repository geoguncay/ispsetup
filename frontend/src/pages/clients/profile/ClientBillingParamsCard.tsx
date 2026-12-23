import type { ClientResponse } from '@/types/api'
import { CreditCard, Info } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { InfoRow } from './InfoRow'

const yesNo = (v: boolean | undefined) => (v ? 'Sí' : 'No')

function Label({ text, help }: { text: string; help: string }) {
  return (
    <span className="inline-flex items-center gap-1" title={help}>
      {text}
      <Info className="h-3 w-3 opacity-60" aria-label={help} />
    </span>
  )
}

/** Parámetros de facturación del cliente, con una ayuda (al pasar el cursor) de qué hace cada uno. */
export function ClientBillingParamsCard({ client }: { client: ClientResponse }) {
  const dateFormat = useDateFormat()

  return (
    <div className="glass-card p-5 space-y-4">
      <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5 pb-2 border-b border-border/30">
        <CreditCard className="w-3.5 h-3.5" /> Parámetros de facturación
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 text-xs">
        <div>
          <InfoRow label="Inicio de facturación" value={client.billing_start ? formatDate(client.billing_start, dateFormat) : '—'} mono />
          <InfoRow label="Ciclo" value={`Día ${client.billing_period_start_day || 1}`} />
          <InfoRow label="Tipo de facturación" value={client.billing_type === 'backward' ? 'Postpago' : 'Prepago'} />
          <InfoRow label="Emitir factura con anticipación" value={`${client.invoice_advance_days ?? 0} días`} last />
        </div>
        <div>
          <InfoRow
            label={<Label text="Aplicar pagos automáticamente" help="Lo que sobra de un pago cubre las demás facturas abiertas, de la más antigua a la más nueva. Si está apagado, el excedente queda como saldo a favor." />}
            value={yesNo(client.auto_apply_payment)}
          />
          <InfoRow
            label={<Label text="Usar saldo a favor automáticamente" help="El saldo a favor se descuenta solo de cada factura nueva. Si está apagado, se aplica a mano con «Aplicar saldo a favor»." />}
            value={yesNo(client.use_auto_credit)}
          />
          <InfoRow label="Prorrateo en factura separada" value={yesNo(client.separate_proration)} />
          <InfoRow label="Aprobar y enviar facturas automáticamente" value={yesNo(client.auto_approve_send)} />
          <InfoRow
            label={<Label text="Detener facturación si está suspendido" help="Mientras el cliente esté suspendido no se le generan facturas mensuales." />}
            value={yesNo(client.stop_billing_when_suspended)}
            last
          />
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">Se cambian desde Editar cliente → Facturación.</p>
    </div>
  )
}
