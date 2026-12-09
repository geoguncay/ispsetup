import { AlertOctagon, AlertTriangle, Info } from 'lucide-react'
import type { TopologyAlert } from './topologyTypes'

const STYLE: Record<TopologyAlert['severity'], { box: string; icon: React.ComponentType<{ className?: string }> }> = {
  critical: { box: 'border-red-500/40 bg-red-500/10 text-red-300', icon: AlertOctagon },
  warning: { box: 'border-amber-500/40 bg-amber-500/10 text-amber-300', icon: AlertTriangle },
  info: { box: 'border-sky-500/30 bg-sky-500/10 text-sky-300', icon: Info },
}

/** Qué está caído en la red de este router y a cuántos clientes afecta. */
export function TopologyAlerts({ alerts }: { alerts: TopologyAlert[] }) {
  if (alerts.length === 0) return null
  return (
    <div className="space-y-2" role="status" aria-live="polite">
      {alerts.map((alert) => {
        const { box, icon: Icon } = STYLE[alert.severity]
        return (
          <div key={`${alert.code}-${alert.message}`} className={`flex items-start gap-2.5 rounded-lg border px-4 py-2.5 text-sm ${box}`}>
            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{alert.message}</span>
          </div>
        )
      })}
    </div>
  )
}
