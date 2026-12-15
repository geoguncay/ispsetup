/**
 * InspectorPanel — Panel lateral derecho estilo NOC con telemetría en vivo, perfil de enlace y acciones rápidas.
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity,
  ArrowRight,
  Compass,
  Crosshair,
  ExternalLink,
  Link2,
  MapPin,
  Move,
  Pencil,
  Radio,
  Router as RouterIcon,
  Save,
  Shuffle,
  Signal,
  Trash2,
  User,
  Wifi,
  X,
} from 'lucide-react'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import type { SectorCoveragePatch } from '../geo/SectorCoverageLayer'
import { bearingDeg } from '../radio/geo'
import {
  formatBps,
  formatDistance,
  formatUptimeSeconds,
  haversineMeters,
  LINK_KIND_COLOR,
  LINK_KIND_LABEL,
  signalColor,
  type LinkKind,
  type NodeType,
  type SelectionTarget,
  type SnapshotAccessPoint,
  type SnapshotClient,
  type SnapshotLink,
  type SnapshotLoadBalancer,
  type SnapshotRouter,
  type TopologySnapshot,
} from '../types'

interface Props {
  selection: SelectionTarget
  snapshot: TopologySnapshot | undefined
  editing: boolean
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  liveCoverage?: Record<string, SectorCoveragePatch>
  onPreviewApCoverage?: (id: string, patch: SectorCoveragePatch) => void
  onUpdateApCoverage?: (
    id: string,
    patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
  ) => void
  onEditAp?: (ap: SnapshotAccessPoint) => void
  onDeleteAp?: (ap: SnapshotAccessPoint) => void
  onUpdateLink?: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  onDeleteLink?: (id: string) => void
  onMaterializeLink?: (link: SnapshotLink) => void
  onOpenRfProfile?: () => void
  canOpenRfProfile?: boolean
  movingNodeKey?: string | null
  onStartMoveNode?: (type: NodeType, id: string, name: string) => void
  isAdmin?: boolean
  saving?: boolean
}

const VALID_BADGE_STATUS = ['online', 'offline', 'tunnel_down', 'degraded', 'no_internet', 'unknown'] as const
type BadgeStatus = (typeof VALID_BADGE_STATUS)[number]

function toBadgeStatus(s?: string | null): BadgeStatus {
  return (VALID_BADGE_STATUS as readonly string[]).includes(s ?? '') ? (s as BadgeStatus) : 'unknown'
}

function MetricBox({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-lg border border-border/50 bg-secondary/35 px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xs font-semibold font-mono truncate" style={accent ? { color: accent } : undefined}>
        {value}
      </div>
    </div>
  )
}

function NodeChip({
  label,
  sub,
  onClick,
}: {
  label: string
  sub?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/50 bg-secondary/30 px-2.5 py-1.5 text-left text-xs hover:border-primary/50 hover:bg-secondary/60 transition-colors"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground">{label}</span>
        {sub && <span className="block truncate text-[10px] font-mono text-muted-foreground">{sub}</span>}
      </span>
      <Crosshair className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
}

export function InspectorPanel({
  selection,
  snapshot,
  editing,
  onClose,
  onFocusNode,
  liveCoverage,
  onPreviewApCoverage,
  onUpdateApCoverage,
  onEditAp,
  onDeleteAp,
  onUpdateLink,
  onDeleteLink,
  onMaterializeLink,
  onOpenRfProfile,
  canOpenRfProfile = false,
  movingNodeKey = null,
  onStartMoveNode,
  isAdmin = false,
  saving = false,
}: Props) {
  if (!selection || !snapshot) return null

  return (
    <aside className="absolute inset-x-2 bottom-2 top-auto z-[550] max-h-[68dvh] flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-md animate-fade-in md:inset-x-auto md:left-auto md:right-3 md:top-[68px] md:bottom-3 md:max-h-none md:w-80 lg:w-96 md:rounded-xl">
      <div className="mx-auto mt-2 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-border/80 md:hidden" />
      {selection.kind === 'node' && selection.nodeType === 'load_balancer' && (
        <LoadBalancerDetails
          lb={snapshot.load_balancers.find((x) => x.id === selection.id)}
          routers={snapshot.routers.filter((r) => r.uplink_type === 'load_balancer' && r.uplink_id === selection.id)}
          onClose={onClose}
          onFocusNode={onFocusNode}
          isMoving={movingNodeKey === `load_balancer:${selection.id}`}
          onStartMove={isAdmin ? onStartMoveNode : undefined}
        />
      )}
      {selection.kind === 'node' && selection.nodeType === 'router' && (
        <RouterDetails
          router={snapshot.routers.find((x) => x.id === selection.id)}
          snapshot={snapshot}
          onClose={onClose}
          onFocusNode={onFocusNode}
          isMoving={movingNodeKey === `router:${selection.id}`}
          onStartMove={isAdmin ? onStartMoveNode : undefined}
        />
      )}
      {selection.kind === 'node' && selection.nodeType === 'ap' && (
        <AccessPointDetails
          ap={snapshot.access_points.find((x) => x.id === selection.id)}
          snapshot={snapshot}
          editing={editing}
          saving={saving}
          onClose={onClose}
          onFocusNode={onFocusNode}
          livePatch={liveCoverage?.[selection.id]}
          onPreviewCoverage={onPreviewApCoverage}
          onUpdateCoverage={onUpdateApCoverage}
          onEdit={onEditAp}
          onDelete={onDeleteAp}
          onOpenRfProfile={canOpenRfProfile ? onOpenRfProfile : undefined}
          isMoving={movingNodeKey === `ap:${selection.id}`}
          onStartMove={onStartMoveNode}
        />
      )}
      {selection.kind === 'node' && selection.nodeType === 'client' && (
        <ClientDetails
          client={snapshot.clients.find((x) => x.id === selection.id)}
          snapshot={snapshot}
          onClose={onClose}
          onFocusNode={onFocusNode}
          isMoving={movingNodeKey === `client:${selection.id}`}
          onStartMove={onStartMoveNode}
        />
      )}
      {selection.kind === 'link' && (
        <LinkDetails
          link={snapshot.links.find((l) => l.id === selection.id)}
          snapshot={snapshot}
          saving={saving}
          onClose={onClose}
          onFocusNode={onFocusNode}
          onUpdate={onUpdateLink}
          onDelete={onDeleteLink}
          onMaterialize={onMaterializeLink}
          onOpenRfProfile={canOpenRfProfile ? onOpenRfProfile : undefined}
        />
      )}
    </aside>
  )
}

function PanelHeader({
  icon: Icon,
  iconBg,
  kicker,
  title,
  status,
  onClose,
  onFocus,
}: {
  icon: typeof RouterIcon
  iconBg: string
  kicker: string
  title: string
  status?: string | null
  onClose: () => void
  onFocus?: () => void
}) {
  return (
    <div className="flex items-start gap-3 border-b border-border/60 p-4">
      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
        <Icon className="h-4.5 w-4.5 text-white" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{kicker}</div>
        <h3 className="truncate text-sm font-bold text-foreground">{title}</h3>
        {status && (
          <div className="mt-1">
            <RouterStatusBadge status={toBadgeStatus(status)} size="sm" />
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {onFocus && (
          <button
            type="button"
            onClick={onFocus}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            title="Centrar vista en este elemento"
          >
            <Crosshair className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

function LoadBalancerDetails({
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

function RouterDetails({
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

function AccessPointDetails({
  ap,
  snapshot,
  editing,
  saving,
  onClose,
  onFocusNode,
  livePatch,
  onPreviewCoverage,
  onUpdateCoverage,
  onEdit,
  onDelete,
  onOpenRfProfile,
  isMoving,
  onStartMove,
}: {
  ap: SnapshotAccessPoint | undefined
  snapshot: TopologySnapshot
  editing: boolean
  saving: boolean
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  livePatch?: SectorCoveragePatch
  onPreviewCoverage?: (id: string, patch: SectorCoveragePatch) => void
  onUpdateCoverage?: (
    id: string,
    patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
  ) => void
  onEdit?: (ap: SnapshotAccessPoint) => void
  onDelete?: (ap: SnapshotAccessPoint) => void
  onOpenRfProfile?: () => void
  isMoving?: boolean
  onStartMove?: (type: NodeType, id: string, name: string) => void
}) {
  const [heightM, setHeightM] = useState(ap?.antenna_height_m != null ? String(ap.antenna_height_m) : '')
  const syncKey = `${ap?.id ?? ''}|${ap?.antenna_height_m ?? ''}`
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey)
  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey)
    if (ap) {
      setHeightM(ap.antenna_height_m != null ? String(ap.antenna_height_m) : '')
    }
  }

  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPatchRef = useRef<{ apId: string; patch: SectorCoveragePatch } | null>(null)

  useEffect(() => {
    return () => {
      if (commitTimerRef.current) {
        clearTimeout(commitTimerRef.current)
        commitTimerRef.current = null
      }
      if (pendingPatchRef.current && onUpdateCoverage) {
        onUpdateCoverage(pendingPatchRef.current.apId, pendingPatchRef.current.patch)
        pendingPatchRef.current = null
      }
    }
  }, [onUpdateCoverage])

  if (!ap) return null

  const rotation = livePatch?.rotation_deg ?? ap.rotation_deg ?? 0
  const beamwidth = livePatch?.beamwidth_deg ?? ap.beamwidth_deg ?? 90
  const radius = livePatch?.coverage_radius_m ?? ap.coverage_radius_m ?? 1500

  const handleSliderPreview = (next: SectorCoveragePatch) => {
    onPreviewCoverage?.(ap.id, next)
    pendingPatchRef.current = { apId: ap.id, patch: next }
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
    commitTimerRef.current = setTimeout(() => {
      commitTimerRef.current = null
      if (pendingPatchRef.current && onUpdateCoverage) {
        const { apId, patch } = pendingPatchRef.current
        pendingPatchRef.current = null
        onUpdateCoverage(apId, patch)
      }
    }, 380)
  }

  const flushSliderCommit = () => {
    if (commitTimerRef.current) {
      clearTimeout(commitTimerRef.current)
      commitTimerRef.current = null
    }
    if (pendingPatchRef.current && onUpdateCoverage) {
      const { apId, patch } = pendingPatchRef.current
      pendingPatchRef.current = null
      onUpdateCoverage(apId, patch)
    }
  }

  const isPtp = ap.link_mode === 'ptp' || ap.role === 'station'
  const linkedClients = snapshot.clients.filter((c) => c.access_point_id === ap.id)
  const parentRouter = ap.router_id ? snapshot.routers.find((r) => r.id === ap.router_id) : undefined
  const parsedHeight = heightM.trim() === '' ? null : Number(heightM)
  const heightValid = parsedHeight === null || (Number.isFinite(parsedHeight) && parsedHeight >= 0.5 && parsedHeight <= 500)
  const heightDirty = heightValid && parsedHeight !== (ap.antenna_height_m ?? null)

  return (
    <>
      <PanelHeader
        icon={ap.role === 'station' ? Wifi : Radio}
        iconBg={ap.role === 'station' ? 'bg-teal-600' : 'bg-orange-600'}
        kicker={ap.role === 'station' ? 'Antena Estación (PtP)' : isPtp ? 'AP Enlace PtP' : 'AP Sectorial (PtMP)'}
        title={ap.name}
        status={ap.status}
        onClose={onClose}
        onFocus={() => onFocusNode('ap', ap.id)}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <MetricBox
            label="Señal RF"
            value={ap.signal_dbm != null ? `${ap.signal_dbm.toFixed(0)} dBm` : '—'}
            accent={signalColor(ap.signal_dbm)}
          />
          <MetricBox
            label="CCQ"
            value={ap.ccq != null ? `${ap.ccq.toFixed(0)}%` : '—'}
            accent={ap.ccq != null ? (ap.ccq >= 85 ? '#10b981' : ap.ccq >= 70 ? '#f59e0b' : '#ef4444') : undefined}
          />
          <MetricBox label="Tráfico ↓ RX" value={formatBps(ap.rx_bps)} accent="#38bdf8" />
          <MetricBox label="Tráfico ↑ TX" value={formatBps(ap.tx_bps)} accent="#a78bfa" />
          <MetricBox
            label="Frecuencia"
            value={ap.frequency_mhz ? `${ap.frequency_mhz} MHz` : '—'}
          />
          <MetricBox
            label="Canal"
            value={ap.channel_width_mhz ? `${ap.channel_width_mhz} MHz` : '—'}
          />
          <MetricBox
            label="Estaciones SNMP"
            value={ap.connected_stations != null ? `${ap.connected_stations}` : `${linkedClients.length}`}
          />
          <MetricBox label="Uptime" value={formatUptimeSeconds(ap.uptime_seconds)} />
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
          {ap.ip && <div><span className="text-muted-foreground">IP:</span> <span className="font-mono">{ap.ip}</span></div>}
          {ap.ssid && <div><span className="text-muted-foreground">SSID:</span> <span className="font-mono">{ap.ssid}</span></div>}
          {(ap.vendor || ap.model) && (
            <div><span className="text-muted-foreground">Equipo:</span> {[ap.vendor, ap.model].filter(Boolean).join(' ')}</div>
          )}
          {ap.noise_dbm != null && <div><span className="text-muted-foreground">Ruido:</span> {ap.noise_dbm} dBm</div>}
          {(ap.tx_rate_mbps || ap.rx_rate_mbps) && (
            <div>
              <span className="text-muted-foreground">Modulación:</span> TX {ap.tx_rate_mbps ?? '—'} / RX {ap.rx_rate_mbps ?? '—'} Mbps
            </div>
          )}
          {ap.cpu_load != null && <div><span className="text-muted-foreground">CPU:</span> {ap.cpu_load.toFixed(0)}%</div>}
          <div>
            <span className="text-muted-foreground">Altura antena:</span>{' '}
            <span className="font-mono">{ap.antenna_height_m != null ? `${ap.antenna_height_m} m` : '12 m (defecto)'}</span>
          </div>
          {ap.latitude != null && ap.longitude != null && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground pt-0.5">
              <MapPin className="h-3 w-3" /> {ap.latitude.toFixed(5)}, {ap.longitude.toFixed(5)}
            </div>
          )}
          {ap.error && <div className="text-red-400 pt-1">Error SNMP: {ap.error}</div>}
        </div>

        {/* Control interactivo de altura de torre y cobertura sectorial */}
        {onUpdateCoverage && (
          <div className="rounded-lg border border-orange-500/25 bg-orange-500/5 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-orange-300">
                <Compass className="h-3.5 w-3.5" /> {isPtp ? 'Altura de instalación' : 'Torre y cobertura RF'}
              </span>
              {heightDirty && (
                <button
                  type="button"
                  disabled={saving || !heightValid}
                  onClick={() => onUpdateCoverage(ap.id, { antenna_height_m: parsedHeight })}
                  className="flex items-center gap-1 rounded-md bg-orange-500 px-2 py-1 text-[10px] font-semibold text-white hover:bg-orange-400 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" /> Aplicar
                </button>
              )}
            </div>
            <div className="space-y-2 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground mb-1">
                  <span>Altura de torre / antena (AGL)</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0.5}
                      max={500}
                      step={0.5}
                      value={heightM}
                      onChange={(e) => setHeightM(e.target.value)}
                      placeholder="12"
                      className="w-16 rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-right font-mono text-[11px] text-foreground focus:outline-none focus:border-orange-400"
                    />
                    <span className="text-[10px]">m</span>
                  </div>
                </div>
              </div>
              {!isPtp && (
                <>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Azimut / Orientación</span>
                      <span className="font-mono text-foreground">{rotation}°</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={359}
                      step={1}
                      value={rotation}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: Number(e.target.value),
                          beamwidth_deg: beamwidth,
                          coverage_radius_m: radius,
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Apertura del sector</span>
                      <span className="font-mono text-foreground">{beamwidth}°</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={360}
                      step={1}
                      value={beamwidth}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: rotation,
                          beamwidth_deg: Number(e.target.value),
                          coverage_radius_m: radius,
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Alcance visual</span>
                      <span className="font-mono text-foreground">{formatDistance(radius)}</span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={Math.max(10000, radius)}
                      step={10}
                      value={radius}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: rotation,
                          beamwidth_deg: beamwidth,
                          coverage_radius_m: Number(e.target.value),
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {parentRouter && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Router padre</div>
            <NodeChip label={parentRouter.name} sub={parentRouter.lan_ip || parentRouter.ip} onClick={() => onFocusNode('router', parentRouter.id)} />
          </div>
        )}

        {linkedClients.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Clientes asignados ({linkedClients.length})
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1">
              {linkedClients.slice(0, 20).map((c) => (
                <NodeChip
                  key={c.id}
                  label={c.full_name}
                  sub={[c.ip, c.plan_name].filter(Boolean).join(' · ')}
                  onClick={() => onFocusNode('client', c.id)}
                />
              ))}
              {linkedClients.length > 20 && (
                <p className="text-center text-[10px] text-muted-foreground">y {linkedClients.length - 20} clientes más…</p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-border/60 p-3 space-y-2">
        {onStartMove && (
          <button
            type="button"
            onClick={() => onStartMove('ap', ap.id, ap.name)}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
              isMoving
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-border/70 bg-secondary/50 text-foreground hover:bg-secondary'
            }`}
          >
            <Move className="h-3.5 w-3.5" /> {isMoving ? 'Haz clic en el mapa o arrastra...' : 'Mover ubicación'}
          </button>
        )}
        {onOpenRfProfile && (
          <button
            type="button"
            onClick={onOpenRfProfile}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors"
          >
            <Signal className="h-3.5 w-3.5" /> Perfil RF y Zona de Fresnel
          </button>
        )}
        {editing && (onEdit || onDelete) && (
          <div className="flex items-center gap-2">
            {onEdit && (
              <button type="button" onClick={() => onEdit(ap)} className="btn-secondary flex-1 justify-center py-1.5 text-xs">
                <Pencil className="h-3.5 w-3.5" /> Editar
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={() => onDelete(ap)}
                className="flex items-center justify-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        <Link to={`/access-points/${ap.id}`} className="btn-primary w-full justify-center py-2 text-xs">
          Ver perfil del AP <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </>
  )
}

function ClientDetails({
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

function LinkDetails({
  link,
  snapshot,
  saving,
  onClose,
  onFocusNode,
  onUpdate,
  onDelete,
  onMaterialize,
  onOpenRfProfile,
}: {
  link: SnapshotLink | undefined
  snapshot: TopologySnapshot
  saving: boolean
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  onUpdate?: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  onDelete?: (id: string) => void
  onMaterialize?: (link: SnapshotLink) => void
  onOpenRfProfile?: () => void
}) {
  const [kind, setKind] = useState<LinkKind>(link?.kind ?? 'ap')
  const [label, setLabel] = useState(link?.label ?? '')
  const linkKey = `${link?.id ?? ''}|${link?.kind ?? ''}|${link?.label ?? ''}`
  const [prevLinkKey, setPrevLinkKey] = useState(linkKey)
  if (prevLinkKey !== linkKey) {
    setPrevLinkKey(linkKey)
    if (link) {
      setKind(link.kind)
      setLabel(link.label ?? '')
    }
  }

  if (!link) return null

  const resolve = (type: NodeType, id: string) => {
    if (type === 'load_balancer') {
      const lb = snapshot.load_balancers.find((x) => x.id === id)
      return lb ? { name: lb.name, lat: lb.latitude, lng: lb.longitude, sub: lb.ip, ap: undefined as SnapshotAccessPoint | undefined } : null
    }
    if (type === 'router') {
      const r = snapshot.routers.find((x) => x.id === id)
      return r ? { name: r.name, lat: r.latitude, lng: r.longitude, sub: r.lan_ip || r.ip, ap: undefined as SnapshotAccessPoint | undefined } : null
    }
    if (type === 'ap') {
      const a = snapshot.access_points.find((x) => x.id === id)
      return a ? { name: a.name, lat: a.latitude, lng: a.longitude, sub: a.ip ?? undefined, ap: a } : null
    }
    const c = snapshot.clients.find((x) => x.id === id)
    return c ? { name: c.full_name, lat: c.latitude, lng: c.longitude, sub: c.ip ?? undefined, ap: undefined as SnapshotAccessPoint | undefined } : null
  }

  const src = resolve(link.source_type, link.source_id)
  const dst = resolve(link.target_type, link.target_id)
  const hasGeo = src?.lat != null && src.lng != null && dst?.lat != null && dst.lng != null
  const distM = hasGeo ? haversineMeters([src!.lat!, src!.lng!], [dst!.lat!, dst!.lng!]) : null
  const azimuth = hasGeo ? bearingDeg([src!.lat!, src!.lng!], [dst!.lat!, dst!.lng!]) : null
  const rfAp = src?.ap ?? dst?.ap
  const dirty = kind !== link.kind || (label.trim() || null) !== (link.label || null)

  return (
    <>
      <PanelHeader
        icon={Link2}
        iconBg="bg-cyan-600"
        kicker={link.derived ? 'Enlace automático (derivado)' : 'Enlace guardado'}
        title={link.label || LINK_KIND_LABEL[link.kind]}
        onClose={onClose}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Extremos</div>
          {src && (
            <NodeChip
              label={src.name}
              sub={`Origen · ${src.sub ?? link.source_type}`}
              onClick={() => onFocusNode(link.source_type, link.source_id)}
            />
          )}
          <div className="flex justify-center">
            <ArrowRight className="h-4 w-4 rotate-90 text-muted-foreground" />
          </div>
          {dst && (
            <NodeChip
              label={dst.name}
              sub={`Destino · ${dst.sub ?? link.target_type}`}
              onClick={() => onFocusNode(link.target_type, link.target_id)}
            />
          )}
        </div>

        {/* Perfil geográfico y RF del enlace */}
        <div className="rounded-lg border border-border/50 bg-secondary/25 p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
            <span className="flex items-center gap-1.5">
              <Signal className="h-3.5 w-3.5" /> Perfil del enlace
            </span>
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
              style={{ backgroundColor: `${LINK_KIND_COLOR[link.kind]}cc` }}
            >
              {LINK_KIND_LABEL[link.kind]}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <MetricBox label="Distancia" value={distM != null ? formatDistance(distM) : 'Sin GPS'} />
            <MetricBox label="Azimut" value={azimuth != null ? `${azimuth.toFixed(1)}°` : '—'} />
            {rfAp?.frequency_mhz && (
              <MetricBox
                label="Frecuencia"
                value={`${rfAp.frequency_mhz} MHz${rfAp.channel_width_mhz ? ` (${rfAp.channel_width_mhz})` : ''}`}
              />
            )}
            {rfAp?.signal_dbm != null && (
              <MetricBox label="Señal RF" value={`${rfAp.signal_dbm.toFixed(0)} dBm`} accent={signalColor(rfAp.signal_dbm)} />
            )}
            {rfAp?.ccq != null && <MetricBox label="CCQ" value={`${rfAp.ccq.toFixed(0)}%`} />}
            {(rfAp?.rx_bps != null || rfAp?.tx_bps != null) && (
              <MetricBox label="Tráfico" value={`↓${formatBps(rfAp.rx_bps)}`} accent="#38bdf8" />
            )}
          </div>
          {onOpenRfProfile && (
            <button
              type="button"
              onClick={onOpenRfProfile}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors"
            >
              <Signal className="h-3.5 w-3.5" /> Abrir Perfil Terreno / Fresnel
            </button>
          )}
        </div>

        {/* Edición de tipo y etiqueta para enlaces guardados */}
        {!link.derived && onUpdate && (
          <div className="space-y-3 rounded-lg border border-border/50 bg-secondary/20 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Propiedades</div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Tipo de enlace</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as LinkKind)}
                className="input-field py-1.5 text-xs cursor-pointer"
              >
                {(Object.keys(LINK_KIND_LABEL) as LinkKind[]).map((k) => (
                  <option key={k} value={k}>
                    {LINK_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Etiqueta (ej. VLAN, puerto, distancia)</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Ej. SFP1 · 10G / PtP 5.8 GHz"
                className="input-field py-1.5 text-xs"
              />
            </div>
            {dirty && (
              <button
                type="button"
                disabled={saving}
                onClick={() => onUpdate(link.id, { kind, label: label.trim() || null })}
                className="btn-primary w-full justify-center py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5" /> Guardar cambios
              </button>
            )}
          </div>
        )}

        {link.derived && onMaterialize && (
          <div className="rounded-lg border border-dashed border-border/70 p-3 text-xs text-muted-foreground space-y-2">
            <p>
              Este enlace se genera automáticamente desde la configuración de los equipos. Puedes guardarlo para personalizar su tipo, etiqueta o reconectarlo.
            </p>
            <button
              type="button"
              disabled={saving}
              onClick={() => onMaterialize(link)}
              className="btn-secondary w-full justify-center py-1.5 text-xs"
            >
              <Activity className="h-3.5 w-3.5" /> Guardar como enlace editable
            </button>
          </div>
        )}
      </div>

      {!link.derived && onDelete && (
        <div className="border-t border-border/60 p-3">
          <button
            type="button"
            disabled={saving}
            onClick={() => onDelete(link.id)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" /> Eliminar enlace
          </button>
        </div>
      )}
    </>
  )
}
