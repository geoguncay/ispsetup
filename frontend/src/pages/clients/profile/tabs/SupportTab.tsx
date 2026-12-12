import { TicketsTab } from './TicketsTab'
import { DocumentsTab } from './DocumentsTab'
import type { AddToast } from '../types'

/** Tickets de soporte y documentos del cliente. */
export function SupportTab({ clientId, addToast, onCreateTicket }: { clientId: string | undefined; addToast: AddToast; onCreateTicket: () => void }) {
  return (
    <div className="space-y-8">
      <TicketsTab clientId={clientId} onCreateTicket={onCreateTicket} />
      <DocumentsTab clientId={clientId} addToast={addToast} />
    </div>
  )
}
