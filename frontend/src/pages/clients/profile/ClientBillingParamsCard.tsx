import { CreditCard } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { InfoRow } from './InfoRow'

const yesNo = (v: boolean | undefined) => (v ? 'Sí' : 'No')

/** Parámetros de facturación configurados en el cliente. */
export function ClientBillingParamsCard({ client }: { client: any }) {
  const dateFormat = useDateFormat()

  return (
    <div className="glass-card p-5 space-y-4">
      <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5 pb-2 border-b border-border/30">
        <CreditCard className="w-3.5 h-3.5" /> Parámetros de Facturación
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 text-xs">
        <div>
          <InfoRow label="Inicio de facturación" value={client.billing_start ? formatDate(client.billing_start, dateFormat) : '—'} mono />
          <InfoRow label="Ciclo" value={`Día ${client.billing_period_start_day || 1}`} />
          <InfoRow label="Tipo de facturación" value={client.billing_type === 'backward' ? 'Postpago' : 'Prepago'} />
          <InfoRow label="Emitir factura con anticipación" value={`${client.invoice_advance_days ?? 0} días`} last />
        </div>
        <div>
          <InfoRow label="Aplicar pagos automáticamente" value={yesNo(client.auto_apply_payment)} />
          <InfoRow label="Usar saldo a favor automáticamente" value={yesNo(client.use_auto_credit)} />
          <InfoRow label="Prorrateo en factura separada" value={yesNo(client.separate_proration)} />
          <InfoRow label="Aprobar y enviar facturas automáticamente" value={yesNo(client.auto_approve_send)} />
          <InfoRow label="Detener facturación si está suspendido" value={yesNo(client.stop_billing_when_suspended)} last />
        </div>
      </div>
    </div>
  )
}
