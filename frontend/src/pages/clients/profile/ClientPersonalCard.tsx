import type { ClientResponse } from '@/types/api'
import { User } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { InfoRow } from './InfoRow'

/** Datos personales y de contacto del cliente. */
export function ClientPersonalCard({ client }: { client: ClientResponse }) {
  const dateFormat = useDateFormat()

  return (
    <div className="glass-card p-5 space-y-4">
      <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5 pb-2 border-b border-border/30">
        <User className="w-3.5 h-3.5" /> Información Personal
      </h3>
      <div className="space-y-1 text-xs">
        <InfoRow label="Nombre completo" value={client.full_name} />
        <InfoRow label="Identificación" value={client.cedula} mono />
        <InfoRow label="Teléfono" value={client.phone || '—'} />
        <InfoRow label="Correo" value={client.email || '—'} breakAll />
        <InfoRow label="Dirección" value={client.address} />
        <InfoRow label="Fecha de registro" value={formatDate(client.created_at, dateFormat)} />
        <InfoRow label="Última actualización" value={client.updated_at ? formatDate(client.updated_at, dateFormat) : '—'} last />
      </div>
    </div>
  )
}
