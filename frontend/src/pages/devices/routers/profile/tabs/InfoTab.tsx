import { Settings2 } from 'lucide-react'
import { RouterConnectionCard } from '../RouterConnectionCard'
import { RouterLocationCard } from '../RouterLocationCard'
import { OverviewCards } from '../info/OverviewCards'
import { NetworkCard } from '../info/NetworkCard'
import { RecentActivityCard } from '../info/RecentActivityCard'
import type { RouterProfileTab, Client } from '../types'

interface InfoTabProps {
  routerId: string
  router: any
  pollingPaused: boolean
  onSelectTab: (tab: RouterProfileTab) => void
  allClients: Client[]
  isAdmin: boolean
  onEditLocation: () => void
  onOpenSettings: (tab?: 'services' | 'topology') => void
}

/** Información del router: resumen, conexión con sus ajustes operativos, ubicación, red y actividad reciente. */
export function InfoTab({ routerId, router, pollingPaused, onSelectTab, allClients, isAdmin, onEditLocation, onOpenSettings }: InfoTabProps) {
  return (
    <div className="space-y-6">
      {router.settings_configured === true && (
        <OverviewCards routerId={routerId} router={router} pollingPaused={pollingPaused} onSelectTab={onSelectTab} />
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <RouterConnectionCard router={router} isAdmin={isAdmin} onOpenSettings={onOpenSettings} />
        <RouterLocationCard router={router} allClients={allClients} isAdmin={isAdmin} onEditLocation={onEditLocation} />
      </div>

      {router.settings_configured === true && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <NetworkCard routerId={routerId} pollingPaused={pollingPaused} onOpenTopology={() => onSelectTab('topologia')} />
          <RecentActivityCard routerId={routerId} pollingPaused={pollingPaused} onOpenHistory={() => onSelectTab('historial')} />
        </div>
      )}

      {router.settings_configured !== true && (
        <div className="glass-card flex flex-col items-center justify-center p-10 text-center">
          <Settings2 className="mb-3 h-10 w-10 text-muted-foreground/30" />
          <h3 className="mb-1 text-sm font-semibold text-foreground">Configura los ajustes operativos del router</h3>
          <p className="mb-4 max-w-md text-xs leading-relaxed text-muted-foreground">
            Configura los ajustes operativos del router para optimizar su rendimiento y seguridad.
          </p>
          {isAdmin ? (
            <button type="button" onClick={() => onOpenSettings('services')} className="btn-primary text-sm">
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
