import { RouterConnectionCard } from '../RouterConnectionCard'
import { RouterLocationCard } from '../RouterLocationCard'
import { OverviewCards } from '../device/OverviewCards'
import { NetworkCard } from '../device/NetworkCard'
import { RecentActivityCard } from '../device/RecentActivityCard'
import type { RouterProfileTab, Client } from '../types'

interface InfoTabProps {
  routerId: string
  router: any
  pollingPaused: boolean
  onSelectTab: (tab: RouterProfileTab) => void
  allClients: Client[]
  isAdmin: boolean
  onEditLocation: () => void
  onEditTopology: () => void
  onOpenSettings: () => void
}

/** Información del router: resumen, conexión con sus ajustes operativos opcionales, ubicación, red y actividad reciente. */
export function InfoTab({ routerId, router, pollingPaused, onSelectTab, allClients, isAdmin, onEditLocation, onEditTopology, onOpenSettings }: InfoTabProps) {
  return (
    <div className="space-y-6">
      <OverviewCards routerId={routerId} router={router} pollingPaused={pollingPaused} onSelectTab={onSelectTab} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <RouterConnectionCard router={router} isAdmin={isAdmin} onOpenSettings={onOpenSettings} onEditTopology={onEditTopology} />
        <RouterLocationCard router={router} allClients={allClients} isAdmin={isAdmin} onEditLocation={onEditLocation} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <NetworkCard routerId={routerId} pollingPaused={pollingPaused} onOpenTopology={() => onSelectTab('topologia')} />
        <RecentActivityCard routerId={routerId} pollingPaused={pollingPaused} onOpenHistory={() => onSelectTab('historial')} />
      </div>
    </div>
  )
}
