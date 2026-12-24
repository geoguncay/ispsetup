import { Settings2, X } from 'lucide-react'
import { DeviceAlertsPanel, type AlertConfigurableDevice } from '@/pages/devices/shared/DeviceAlertsPanel'
import { Overlay } from '@/components/ui/Overlay'

interface RouterSettingsDialogProps {
  open: boolean
  onClose: () => void
  router: AlertConfigurableDevice
}

/**
 * Ajustes generales del router. Por ahora solo contiene Notificaciones;
 * los ajustes de servicios (seguridad, tráfico, velocidad) están en RouterServicesDialog.
 */
export function RouterSettingsDialog({ open, onClose, router }: RouterSettingsDialogProps) {
  if (!open) return null

  return (
    <Overlay overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" panelClassName="glass-card w-full max-w-3xl mx-4 animate-fade-in max-h-[85vh] flex flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border p-5 shrink-0">
        <div className="flex items-center gap-3">
          <Settings2 className="h-5 w-5 text-brand-400" />
          <div>
            <h2 className="text-base font-semibold text-foreground">Ajustes del router</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{router.name}</p>
          </div>
        </div>
        <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground"><X className="h-5 w-5" /></button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">Notificaciones</h3>
          <DeviceAlertsPanel
            key={`${router.id}:${router.alert_notifications}:${JSON.stringify(router.alert_config ?? {})}`}
            kind="router"
            device={router}
            isAdmin
          />
        </section>
      </div>

      <div className="flex justify-end border-t border-border/50 px-5 py-4 shrink-0">
        <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
      </div>
    </Overlay>
  )
}
