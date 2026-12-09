import { ClientBillingParamsCard } from '../ClientBillingParamsCard'
import { BillingTab } from './BillingTab'
import { PlansTab } from './PlansTab'
import type { AddToast } from '../types'

interface BillingSectionProps {
  clientId: string | undefined
  client: any
  addToast: AddToast
  onNewInvoice: () => void
  onClientChanged: () => void
}

/** Facturación: parámetros, servicios en curso con el total mensual, facturas y pagos. */
export function BillingSection({ clientId, client, addToast, onNewInvoice, onClientChanged }: BillingSectionProps) {
  return (
    <div className="space-y-6">
      <ClientBillingParamsCard client={client} />
      <PlansTab client={client} />
      <BillingTab clientId={clientId} client={client} addToast={addToast} onNewInvoice={onNewInvoice} onClientChanged={onClientChanged} />
    </div>
  )
}
