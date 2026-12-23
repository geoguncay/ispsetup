/**
 * Detalle de un router en el panel de inspección.
 */
import { Link } from 'react-router-dom'
import { ExternalLink, MapPin, Move, Router as RouterIcon } from 'lucide-react'
import { type NodeType, type SnapshotRouter, type TopologySnapshot } from '../../types'
import { MetricBox, NodeChip, PanelHeader } from './shared'

export function RouterDetails({
  router,
  snapshot,
  onClose,
  onFocusNode,
  isMoving,
  onStartMove,
}: {
  router: SnapshotRouter | undefined
  snapshot: TopologySnapshot
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  isMoving?: boolean
  onStartMove?: (type: NodeType, id: string, name: string) => void
}) {
  if (!router) return null
  const attachedAps = snapshot.access_points.filter((a) => a.router_id === router.id)
  const upstreamLb =
    router.uplink_type === 'load_balancer'
      ? snapshot.load_balancers.find((lb) => lb.id === router.uplink_id)
      : undefined
  const upstreamRouter =
    router.uplink_type === 'router'
      ? snapshot.routers.find((r) => r.id === router.uplink_id)
      : undefined

  return (
    <>
      <PanelHeader
        icon={RouterIcon}
        iconBg="bg-blue-600"
        kicker="Router MikroTik"
        title={router.name}
        status={router.status}
        onClose={onClose}
        onFocus={() => onFocusNode('router', router.id)}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <MetricBox label="IP Gestión" value={router.ip} />
          <MetricBox label="IP LAN" value={router.lan_ip ?? '—'} />
          <MetricBox label="Clientes activos" value={`${router.active_client_count} / ${router.client_count}`} accent="#10b981" />
          <MetricBox label="En línea" value={`${router.online_client_count}`} accent="#38bdf8" />
          <MetricBox label="Suspendidos" value={`${router.suspended_client_count}`} accent="#f59e0b" />
          <MetricBox label="Uptime" value={router.uptime ?? '—'} />
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
          {router.hw_model && <div><span className="text-muted-foreground">Equipo:</span> {router.hw_model}</div>}
          {router.ros_version && <div><span className="text-muted-foreground">RouterOS:</span> {router.ros_version}</div>}
          {router.site_name && <div><span className="text-muted-foreground">Sitio:</span> {router.site_name}</div>}
          {router.latitude != null && router.longitude != null && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
              <MapPin className="h-3 w-3" /> {router.latitude.toFixed(5)}, {router.longitude.toFixed(5)}
            </div>
          )}
        </div>

        {(upstreamLb || upstreamRouter) && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Conectado a (Uplink)</div>
            {upstreamLb && (
              <NodeChip
                label={upstreamLb.name}
                sub={`Balanceador · ${upstreamLb.lan_ip || upstreamLb.ip}`}
                onClick={() => onFocusNode('load_balancer', upstreamLb.id)}
              />
            )}
            {upstreamRouter && (
              <NodeChip
                label={upstreamRouter.name}
                sub={`Router · ${upstreamRouter.lan_ip || upstreamRouter.ip}`}
                onClick={() => onFocusNode('router', upstreamRouter.id)}
              />
            )}
          </div>
        )}

        {attachedAps.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              APs / Radioenlaces ({attachedAps.length})
            </div>
            <div className="space-y-1.5">
              {attachedAps.map((a) => (
                <NodeChip
                  key={a.id}
                  label={a.name}
                  sub={[a.ip, a.frequency_mhz ? `${a.frequency_mhz} MHz` : null, `${a.client_count} clientes`].filter(Boolean).join(' · ')}
                  onClick={() => onFocusNode('ap', a.id)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="border-t border-border/60 p-3 space-y-2">
        {onStartMove && (
          <button
            type="button"
            onClick={() => onStartMove('router', router.id, router.name)}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
              isMoving
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-border/70 bg-secondary/50 text-foreground hover:bg-secondary'
            }`}
          >
            <Move className="h-3.5 w-3.5" /> {isMoving ? 'Haz clic en el mapa o arrastra...' : 'Mover ubicación'}
          </button>
        )}
        <Link to={`/routers/${router.id}`} className="btn-primary w-full justify-center py-2 text-xs">
          Ver perfil del router <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </>
  )
}

