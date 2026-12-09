import { Settings2 } from 'lucide-react'
import { RouterConnectionCard } from '../RouterConnectionCard'
import { RouterLocationCard } from '../RouterLocationCard'
import { RouterSettingsSummary } from '../RouterSettingsSummary'
import type { Client } from '../types'

interface InfoTabProps {
  router: any
  allClients: Client[]
  isAdmin: boolean
  onEditLocation: () => void
  onOpenSettings: () => void
}

/** Información del router: conexión, ubicación y ajustes operativos (seguridad, registro de tráfico y control de velocidad). */
export function InfoTab({ router, allClients, isAdmin, onEditLocation, onOpenSettings }: InfoTabProps) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <RouterConnectionCard router={router} />
        <RouterLocationCard router={router} allClients={allClients} isAdmin={isAdmin} onEditLocation={onEditLocation} />
      </div>

      {router.settings_configured === true ? (
        <RouterSettingsSummary router={router} isAdmin={isAdmin} onOpenSettings={onOpenSettings} />
      ) : (
        <div className="glass-card flex flex-col items-center justify-center p-10 text-center">
          <Settings2 className="mb-3 h-10 w-10 text-muted-foreground/30" />
          <h3 className="mb-1 text-sm font-semibold text-foreground">Configura los ajustes operativos del router</h3>
          <p className="mb-4 max-w-md text-xs leading-relaxed text-muted-foreground">
            Configura los ajustes operativos del router para optimizar su rendimiento y seguridad.
          </p>
          {isAdmin ? (
            <button type="button" onClick={onOpenSettings} className="btn-primary text-sm">
              <Settings2 className="h-4 w-4" />
              Realizar ajustes
            </button>
          ) : (
            <p className="text-xs text-amber-400">Un administrador debe completar esta configuración.</p>
          )}
        </div>
      )}
    </div>
  )
}
