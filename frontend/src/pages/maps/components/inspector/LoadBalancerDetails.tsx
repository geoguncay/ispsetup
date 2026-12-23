/**
 * Detalle de un balanceador en el panel de inspección.
 */
import { Link } from 'react-router-dom'
import { ExternalLink, MapPin, Move, Shuffle } from 'lucide-react'
import { type NodeType, type SnapshotLoadBalancer, type SnapshotRouter } from '../../types'
import { MetricBox, NodeChip, PanelHeader } from './shared'

export function LoadBalancerDetails({
  lb,
  routers,
  onClose,
  onFocusNode,
  isMoving,
  onStartMove,
}: {
  lb: SnapshotLoadBalancer | undefined
  routers: SnapshotRouter[]
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  isMoving?: boolean
  onStartMove?: (type: NodeType, id: string, name: string) => void
}) {
  if (!lb) return null
  return (
    <>
      <PanelHeader
        icon={Shuffle}
        iconBg="bg-violet-600"
        kicker="Balanceador de carga"
        title={lb.name}
        status={lb.status}
        onClose={onClose}
        onFocus={() => onFocusNode('load_balancer', lb.id)}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <MetricBox label="IP Gestión" value={lb.ip} />
          <MetricBox label="IP LAN" value={lb.lan_ip ?? '—'} />
          <MetricBox label="Algoritmo" value={lb.algorithm.toUpperCase()} />
          <MetricBox label="Uptime" value={lb.uptime ?? '—'} />
          <MetricBox label="Enlaces WAN" value={`${lb.wan_count}`} accent="#38bdf8" />
          <MetricBox label="Redes LAN" value={`${lb.lan_count}`} accent="#a78bfa" />
        </div>

        {(lb.hw_model || lb.site_name) && (
          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
            {lb.hw_model && <div><span className="text-muted-foreground">Modelo:</span> {lb.hw_model}</div>}
            {lb.site_name && <div><span className="text-muted-foreground">Sitio:</span> {lb.site_name}</div>}
            {lb.latitude != null && lb.longitude != null && (
              <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                <MapPin className="h-3 w-3" /> {lb.latitude.toFixed(5)}, {lb.longitude.toFixed(5)}
              </div>
            )}
          </div>
        )}

        {routers.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Routers aguas abajo ({routers.length})
            </div>
            <div className="space-y-1.5">
              {routers.map((r) => (
                <NodeChip
                  key={r.id}
                  label={r.name}
                  sub={`${r.lan_ip || r.ip} · ${r.client_count} clientes`}
                  onClick={() => onFocusNode('router', r.id)}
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
            onClick={() => onStartMove('load_balancer', lb.id, lb.name)}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
              isMoving
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-border/70 bg-secondary/50 text-foreground hover:bg-secondary'
            }`}
          >
            <Move className="h-3.5 w-3.5" /> {isMoving ? 'Haz clic en el mapa o arrastra...' : 'Mover ubicación'}
          </button>
        )}
        <Link to={`/load-balancers/${lb.id}`} className="btn-primary w-full justify-center py-2 text-xs">
          Ver perfil del balanceador <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </>
  )
}

