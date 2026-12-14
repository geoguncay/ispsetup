/**
 * Nodos personalizados estilo NOC (soporta tema Oscuro y Claro) para React Flow.
 */
import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  ChevronDown,
  ChevronRight,
  Radio,
  Router as RouterIcon,
  Shuffle,
  User,
  Users,
  Wifi,
} from 'lucide-react'
import {
  formatBps,
  signalColor,
  statusHex,
  type LayoutDirection,
  type SnapshotAccessPoint,
  type SnapshotClient,
  type SnapshotLoadBalancer,
  type SnapshotRouter,
} from '../types'

interface BaseNodeData extends Record<string, unknown> {
  direction: LayoutDirection
  editing: boolean
  highlighted?: boolean
  isLight?: boolean
}

export interface LbNodeData extends BaseNodeData {
  lb: SnapshotLoadBalancer
}

export interface RouterNodeData extends BaseNodeData {
  router: SnapshotRouter
}

export interface ApNodeData extends BaseNodeData {
  ap: SnapshotAccessPoint
}

export interface ClientGroupNodeData extends BaseNodeData {
  groupKey: string
  parentLabel: string
  totalCount: number
  onlineCount: number
  suspendedCount: number
  expanded: boolean
  onToggleExpand: (groupKey: string) => void
}

export interface ClientNodeData extends BaseNodeData {
  client: SnapshotClient
}

function NodeHandles({
  direction,
  editing,
  isLight = false,
  hideSource = false,
}: {
  direction: LayoutDirection
  editing: boolean
  isLight?: boolean
  hideSource?: boolean
}) {
  const targetPos = direction === 'TB' ? Position.Top : Position.Left
  const sourcePos = direction === 'TB' ? Position.Bottom : Position.Right
  const base = editing
    ? `!h-3 !w-3 !border-2 ${isLight ? '!border-white !bg-blue-600' : '!border-background !bg-brand-400'} hover:!scale-125 transition-transform`
    : `!h-2 !w-2 !border-0 ${isLight ? '!bg-slate-400' : '!bg-slate-500/70'}`

  return (
    <>
      <Handle type="target" position={targetPos} className={base} />
      {!hideSource && <Handle type="source" position={sourcePos} className={base} />}
    </>
  )
}

function StatusLed({ status }: { status?: string | null }) {
  const color = statusHex(status)
  const pulse = status === 'online' || status === 'degraded' || status === 'tunnel_down'
  return (
    <span className="relative flex h-2.5 w-2.5 shrink-0">
      {pulse && (
        <span
          className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-45"
          style={{ backgroundColor: color }}
        />
      )}
      <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
    </span>
  )
}

export const LoadBalancerNode = memo(function LoadBalancerNode({ data, selected }: NodeProps) {
  const { lb, direction, editing, highlighted, isLight } = data as LbNodeData
  const surface = isLight ? 'bg-white/95 text-slate-900 shadow-md' : 'bg-card/95 text-foreground shadow-lg'
  const muted = isLight ? 'text-slate-500' : 'text-muted-foreground'
  const divider = isLight ? 'border-slate-200' : 'border-border/50'
  return (
    <div
      className={`w-[236px] rounded-xl border px-3 py-2.5 backdrop-blur-sm transition-all ${surface} ${
        selected || highlighted
          ? 'border-violet-500 ring-2 ring-violet-400/40'
          : isLight
            ? 'border-violet-300 hover:border-violet-500'
            : 'border-violet-500/40 hover:border-violet-400/70'
      }`}
    >
      <NodeHandles direction={direction} editing={editing} isLight={isLight} />
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-white">
          <Shuffle className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-bold">{lb.name}</span>
            <StatusLed status={lb.status} />
          </div>
          <div className={`truncate font-mono text-[10px] ${muted}`}>{lb.lan_ip || lb.ip}</div>
        </div>
      </div>

      <div className={`mt-2 flex items-center justify-between gap-1.5 border-t pt-1.5 text-[10px] ${divider}`}>
        <span
          className={`rounded px-1.5 py-0.5 font-semibold uppercase ${
            isLight ? 'bg-violet-100 text-violet-700' : 'bg-violet-500/15 text-violet-300'
          }`}
        >
          {lb.algorithm}
        </span>
        <span className={`font-mono ${muted}`}>
          {lb.wan_count} WAN · {lb.lan_count} LAN
        </span>
      </div>
    </div>
  )
})

export const RouterNode = memo(function RouterNode({ data, selected }: NodeProps) {
  const { router, direction, editing, highlighted, isLight } = data as RouterNodeData
  const surface = isLight ? 'bg-white/95 text-slate-900 shadow-md' : 'bg-card/95 text-foreground shadow-lg'
  const muted = isLight ? 'text-slate-500' : 'text-muted-foreground'
  const divider = isLight ? 'border-slate-200' : 'border-border/50'
  return (
    <div
      className={`w-[232px] rounded-xl border px-3 py-2.5 backdrop-blur-sm transition-all ${surface} ${
        selected || highlighted
          ? 'border-blue-500 ring-2 ring-blue-400/40'
          : isLight
            ? 'border-blue-300 hover:border-blue-500'
            : 'border-blue-500/40 hover:border-blue-400/70'
      }`}
    >
      <NodeHandles direction={direction} editing={editing} isLight={isLight} />
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
          <RouterIcon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-bold">{router.name}</span>
            <StatusLed status={router.status} />
          </div>
          <div className={`truncate font-mono text-[10px] ${muted}`}>{router.lan_ip || router.ip}</div>
        </div>
      </div>

      <div className={`mt-2 flex items-center justify-between gap-1.5 border-t pt-1.5 text-[10px] ${divider}`}>
        <span className={`truncate ${muted}`}>{router.site_name || router.hw_model || 'Router'}</span>
        <span className={`shrink-0 font-mono font-semibold ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>
          {router.active_client_count}/{router.client_count} cli
        </span>
      </div>
    </div>
  )
})

export const AccessPointNode = memo(function AccessPointNode({ data, selected }: NodeProps) {
  const { ap, direction, editing, highlighted, isLight } = data as ApNodeData
  const isStation = ap.role === 'station'
  const isPtp = ap.link_mode === 'ptp' || isStation
  const surface = isLight ? 'bg-white/95 text-slate-900 shadow-md' : 'bg-card/95 text-foreground shadow-lg'
  const muted = isLight ? 'text-slate-500' : 'text-muted-foreground'
  const divider = isLight ? 'border-slate-200' : 'border-border/50'

  const accentBorder = isStation
    ? selected || highlighted
      ? 'border-teal-500 ring-2 ring-teal-400/40'
      : isLight
        ? 'border-teal-300 hover:border-teal-500'
        : 'border-teal-500/40 hover:border-teal-400/70'
    : selected || highlighted
      ? 'border-orange-500 ring-2 ring-orange-400/40'
      : isLight
        ? 'border-orange-300 hover:border-orange-500'
        : 'border-orange-500/40 hover:border-orange-400/70'

  return (
    <div className={`w-[236px] rounded-xl border px-3 py-2.5 backdrop-blur-sm transition-all ${surface} ${accentBorder}`}>
      <NodeHandles direction={direction} editing={editing} isLight={isLight} />
      <div className="flex items-center gap-2">
        <div
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white ${
            isStation ? 'bg-teal-600' : 'bg-orange-600'
          }`}
        >
          {isStation ? <Wifi className="h-3.5 w-3.5" /> : <Radio className="h-3.5 w-3.5" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-bold">{ap.name}</span>
            <StatusLed status={ap.status} />
          </div>
          <div className={`truncate font-mono text-[10px] ${muted}`}>
            {[ap.ip, ap.frequency_mhz ? `${ap.frequency_mhz} MHz` : null].filter(Boolean).join(' · ') ||
              (isPtp ? 'PtP' : 'PtMP')}
          </div>
        </div>
      </div>

      <div className={`mt-2 flex items-center justify-between gap-1.5 border-t pt-1.5 text-[10px] font-mono ${divider}`}>
        <div className="flex items-center gap-1.5">
          {ap.signal_dbm != null && (
            <span className="font-semibold" style={{ color: signalColor(ap.signal_dbm) }}>
              {ap.signal_dbm.toFixed(0)} dBm
            </span>
          )}
          {ap.ccq != null && <span className={muted}>CCQ {ap.ccq.toFixed(0)}%</span>}
          {ap.signal_dbm == null && ap.ccq == null && (
            <span className={`uppercase ${muted}`}>{isStation ? 'Estación' : isPtp ? 'AP PtP' : 'Sector'}</span>
          )}
        </div>
        <span className={isLight ? 'text-sky-700 font-semibold' : 'text-cyan-400'}>
          {ap.rx_bps != null ? `↓${formatBps(ap.rx_bps)}` : `${ap.connected_stations ?? ap.client_count} est`}
        </span>
      </div>
    </div>
  )
})

export const ClientGroupNode = memo(function ClientGroupNode({ data }: NodeProps) {
  const { groupKey, totalCount, onlineCount, suspendedCount, expanded, onToggleExpand, direction, editing, isLight } =
    data as ClientGroupNodeData
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onToggleExpand(groupKey)
      }}
      className={`w-[204px] rounded-xl border border-dashed px-3 py-2 text-left shadow-md backdrop-blur-sm transition-all ${
        isLight
          ? 'border-emerald-500/70 bg-emerald-50 text-emerald-950 hover:bg-emerald-100'
          : 'border-emerald-500/45 bg-emerald-500/10 text-foreground hover:border-emerald-400 hover:bg-emerald-500/15'
      }`}
    >
      <NodeHandles direction={direction} editing={editing} isLight={isLight} hideSource={!expanded} />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Users className={`h-4 w-4 shrink-0 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
          <div className="min-w-0">
            <div className="text-xs font-semibold">
              {totalCount} cliente{totalCount === 1 ? '' : 's'}
            </div>
            <div className={`text-[10px] font-mono ${isLight ? 'text-emerald-800/80' : 'text-muted-foreground'}`}>
              {onlineCount > 0 ? `${onlineCount} online` : 'Ver detalle'}
              {suspendedCount > 0 ? ` · ${suspendedCount} susp` : ''}
            </div>
          </div>
        </div>
        {expanded ? (
          <ChevronDown className={`h-4 w-4 shrink-0 ${isLight ? 'text-emerald-700' : 'text-emerald-300'}`} />
        ) : (
          <ChevronRight className={`h-4 w-4 shrink-0 ${isLight ? 'text-emerald-700' : 'text-emerald-300'}`} />
        )}
      </div>
    </button>
  )
})

export const ClientNode = memo(function ClientNode({ data, selected }: NodeProps) {
  const { client, direction, editing, highlighted, isLight } = data as ClientNodeData
  const status = client.connection_online === true ? 'online' : client.connection_online === false ? 'offline' : 'unknown'
  const surface = isLight ? 'bg-white/95 text-slate-900 shadow-sm' : 'bg-card/95 text-foreground shadow-md'
  return (
    <div
      className={`w-[196px] rounded-lg border px-2.5 py-2 backdrop-blur-sm transition-all ${surface} ${
        selected || highlighted
          ? 'border-emerald-500 ring-2 ring-emerald-400/40'
          : client.active
            ? isLight
              ? 'border-emerald-300 hover:border-emerald-500'
              : 'border-emerald-500/35 hover:border-emerald-400/70'
            : isLight
              ? 'border-amber-300 hover:border-amber-500'
              : 'border-amber-500/40 hover:border-amber-400/70'
      }`}
    >
      <NodeHandles direction={direction} editing={editing} isLight={isLight} hideSource />
      <div className="flex items-center gap-2">
        <div
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white ${
            client.active ? 'bg-emerald-600' : 'bg-amber-600'
          }`}
        >
          <User className="h-3 w-3" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[11px] font-semibold">{client.full_name}</span>
            <StatusLed status={status} />
          </div>
          <div className={`truncate font-mono text-[9.5px] ${isLight ? 'text-slate-500' : 'text-muted-foreground'}`}>
            {[client.ip, client.plan_name].filter(Boolean).join(' · ') || client.cedula}
          </div>
        </div>
      </div>
    </div>
  )
})

export const TOPOLOGY_NODE_TYPES = {
  loadBalancer: LoadBalancerNode,
  router: RouterNode,
  accessPoint: AccessPointNode,
  clientGroup: ClientGroupNode,
  client: ClientNode,
}
