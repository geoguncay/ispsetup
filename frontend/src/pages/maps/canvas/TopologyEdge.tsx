/**
 * TopologyEdge — Enlace personalizado para React Flow con color por tipo/salud, animación de tráfico y etiqueta.
 */
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react'
import { LINK_KIND_COLOR, type LinkKind } from '../types'

export interface TopologyEdgeData extends Record<string, unknown> {
  kind: LinkKind
  derived?: boolean
  labelText?: string | null
  showLabel?: boolean
  healthy?: 'online' | 'degraded' | 'offline' | 'unknown'
  animatedFlow?: boolean
  isGroupEdge?: boolean
  isLight?: boolean
}

export function TopologyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps) {
  const edgeData = (data ?? {}) as TopologyEdgeData
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 16,
  })

  let stroke = LINK_KIND_COLOR[edgeData.kind ?? 'ap'] ?? '#22c55e'
  if (edgeData.healthy === 'offline') stroke = '#ef4444'
  else if (edgeData.healthy === 'degraded') stroke = '#f59e0b'
  if (selected) stroke = '#38bdf8'

  const strokeWidth = selected ? 3.5 : edgeData.kind === 'uplink' || edgeData.kind === 'ptp' ? 2.5 : 1.75
  const dashed = edgeData.derived || edgeData.isGroupEdge

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke,
          strokeWidth,
          strokeDasharray: dashed ? '6 4' : edgeData.animatedFlow ? '8 5' : undefined,
          opacity: edgeData.isGroupEdge ? 0.65 : 0.92,
          animation: edgeData.animatedFlow && !dashed ? 'nocEdgeFlow 1.2s linear infinite' : undefined,
        }}
      />
      {edgeData.showLabel && edgeData.labelText && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
            }}
            className={`rounded-md border px-1.5 py-0.5 text-[9.5px] font-mono font-medium shadow-sm backdrop-blur-sm ${
              edgeData.isLight
                ? 'border-slate-300 bg-white/95 text-slate-800'
                : 'border-border/80 bg-background/90 text-foreground'
            }`}
          >
            {edgeData.labelText}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const TOPOLOGY_EDGE_TYPES = {
  topology: TopologyEdge,
}
