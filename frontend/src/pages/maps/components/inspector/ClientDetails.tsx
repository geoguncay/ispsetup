/**
 * Detalle de un cliente en el panel de inspección.
 */
import { Link } from 'react-router-dom'
import { ExternalLink, MapPin, Move, User } from 'lucide-react'
import { type NodeType, type SnapshotClient, type TopologySnapshot } from '../../types'
import { MetricBox, NodeChip, PanelHeader } from './shared'

export function ClientDetails({
  client,
  snapshot,
  onClose,
  onFocusNode,
  isMoving,
  onStartMove,
}: {
  client: SnapshotClient | undefined
  snapshot: TopologySnapshot
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  isMoving?: boolean
  onStartMove?: (type: NodeType, id: string, name: string) => void
}) {
  if (!client) return null
  const router = client.router_id ? snapshot.routers.find((r) => r.id === client.router_id) : undefined
  const ap = client.access_point_id ? snapshot.access_points.find((a) => a.id === client.access_point_id) : undefined

  const commercialLabel = client.active
    ? client.scheduled_suspension
      ? 'Aplazado'
      : 'Activo'
    : client.scheduled_reactivation
      ? 'Reactivación prog.'
      : 'Suspendido'

  return (
    <>
      <PanelHeader
        icon={User}
        iconBg={client.active ? 'bg-emerald-600' : 'bg-amber-600'}
        kicker={`Cliente · ${client.medium === 'fiber' ? 'Fibra óptica' : 'Radioenlace'}`}
        title={client.full_name}
        status={client.connection_online === true ? 'online' : client.connection_online === false ? 'offline' : 'unknown'}
        onClose={onClose}
        onFocus={() => onFocusNode('client', client.id)}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <MetricBox label="Estado comercial" value={commercialLabel} accent={client.active ? '#10b981' : '#f59e0b'} />
          <MetricBox
            label="Latencia"
            value={client.latency_ms != null ? `${client.latency_ms.toFixed(1)} ms` : '—'}
          />
          <MetricBox label="IP" value={client.ip ?? '—'} />
          <MetricBox label="Plan" value={client.plan_name ?? 'Sin plan'} />
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
          <div><span className="text-muted-foreground">Cédula / ID:</span> <span className="font-mono">{client.cedula}</span></div>
          {client.phone && <div><span className="text-muted-foreground">Teléfono:</span> {client.phone}</div>}
          <div><span className="text-muted-foreground">Acceso:</span> {client.access_method.toUpperCase()}</div>
          {client.latitude != null && client.longitude != null && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
              <MapPin className="h-3 w-3" /> {client.latitude.toFixed(5)}, {client.longitude.toFixed(5)}
            </div>
          )}
        </div>

        <div className="space-y-2">
          {ap && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">AP conectado</div>
              <NodeChip label={ap.name} sub={ap.ip ?? undefined} onClick={() => onFocusNode('ap', ap.id)} />
            </div>
          )}
          {router && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Router</div>
              <NodeChip label={router.name} sub={router.lan_ip || router.ip} onClick={() => onFocusNode('router', router.id)} />
            </div>
          )}
        </div>
      </div>
      <div className="border-t border-border/60 p-3 space-y-2">
        {onStartMove && (
          <button
            type="button"
            onClick={() => onStartMove('client', client.id, client.full_name)}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
              isMoving
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-border/70 bg-secondary/50 text-foreground hover:bg-secondary'
            }`}
          >
            <Move className="h-3.5 w-3.5" /> {isMoving ? 'Haz clic en el mapa o arrastra...' : 'Mover ubicación'}
          </button>
        )}
        <Link to={`/clients/${client.id}`} className="btn-primary w-full justify-center py-2 text-xs">
          Ver perfil del cliente <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </>
  )
}

