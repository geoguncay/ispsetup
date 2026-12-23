import type { ClientResponse } from '@/types/api'
import { ClientPlanCard } from '../ClientPlanCard'
import { ClientNetworkCard } from '../ClientNetworkCard'
import { ClientPppoeSessionCard } from '../ClientPppoeSessionCard'
import type { AddToast } from '../types'

interface ServiceTabProps {
  clientId: string | undefined
  client: ClientResponse
  addToast: AddToast
  activeSession: any
  isDisconnecting: boolean
  onChangePlan: () => void
  onDisconnect: () => void
}

/** Servicio y red: plan contratado, conectividad y sesión PPPoE en vivo. */
export function ServiceTab({ clientId, client, addToast, activeSession, isDisconnecting, onChangePlan, onDisconnect }: ServiceTabProps) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ClientPlanCard clientId={clientId} client={client} addToast={addToast} onChangePlan={onChangePlan} />
        <ClientNetworkCard client={client} />
      </div>
      {client.access_method === 'pppoe' && (
        <div className="glass-card p-5">
          <ClientPppoeSessionCard activeSession={activeSession} isDisconnecting={isDisconnecting} onDisconnect={onDisconnect} />
        </div>
      )}
    </div>
  )
}
