import type { ClientResponse } from '@/types/api'
import { ClientPersonalCard } from '../ClientPersonalCard'
import { ClientLocationCard } from '../ClientLocationCard'

/** Información del cliente: datos personales y ubicación. */
export function InfoTab({ client }: { client: ClientResponse }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <ClientPersonalCard client={client} />
      <ClientLocationCard client={client} />
    </div>
  )
}
