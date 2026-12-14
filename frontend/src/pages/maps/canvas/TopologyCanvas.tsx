/**
 * TopologyCanvas — Lienzo interactivo NOC de topología de red (React Flow + Dagre).
 * Soporta jerarquía Balanceador → Router → AP/PtP/Estación → Clientes colapsables,
 * drag-and-drop de posiciones, creación visual de conexiones, auto-layout y exportación.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { LayoutGrid, Maximize, Monitor, Moon, Sun, Users } from 'lucide-react'
import { computeDagreLayout } from './layout'
import { TOPOLOGY_EDGE_TYPES, type TopologyEdgeData } from './TopologyEdge'
import {
  TOPOLOGY_NODE_TYPES,
  type ApNodeData,
  type ClientGroupNodeData,
  type ClientNodeData,
  type LbNodeData,
  type RouterNodeData,
} from './TopologyNodes'
import {
  formatDistance,
  haversineMeters,
  makeNodeKey,
  parseNodeKey,
  type CanvasTheme,
  type LinkKind,
  type MapFiltersState,
  type NodeRef,
  type SelectionTarget,
  type SnapshotClient,
} from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

interface Props {
  filtered: FilteredTopology
  filters: MapFiltersState
  canvasTheme: CanvasTheme
  isLight: boolean
  onCanvasThemeChange: (t: CanvasTheme) => void
  editing: boolean
  presentation: boolean
  selection: SelectionTarget
  onSelect: (target: SelectionTarget) => void
  savedPositions: Record<string, { x: number; y: number }>
  onPositionsChange: (next: Record<string, { x: number; y: number }>) => void
  onCreateLink: (source: NodeRef, target: NodeRef, kind: LinkKind) => void
  onDeleteLink: (id: string) => void
  focusTarget: { key: string; nonce: number } | null
  filterFitKey: string
  layoutNonce: number
  onRequestAutoLayout: () => void
  canvasContainerRef?: React.RefObject<HTMLDivElement | null>
}

function inferLinkKind(source: NodeRef, target: NodeRef, clientsById: Map<string, SnapshotClient>): LinkKind {
  if (source.type === 'load_balancer' || target.type === 'load_balancer') return 'uplink'
  if (source.type === 'router' && target.type === 'router') return 'uplink'
  if (source.type === 'ap' && target.type === 'ap') return 'ptp'
  if (source.type === 'client' || target.type === 'client') {
    const cid = source.type === 'client' ? source.id : target.id
    const c = clientsById.get(cid)
    return c?.medium === 'fiber' ? 'fiber' : 'ap'
  }
  return 'ap'
}

function TopologyCanvasInner({
  filtered,
  filters,
  canvasTheme,
  isLight,
  onCanvasThemeChange,
  editing,
  presentation,
  selection,
  onSelect,
  savedPositions,
  onPositionsChange,
  onCreateLink,
  onDeleteLink,
  focusTarget,
  filterFitKey,
  layoutNonce,
  onRequestAutoLayout,
  canvasContainerRef,
}: Props) {
  const rf = useReactFlow()
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const didInitialFit = useRef(false)
  const positionsRef = useRef(savedPositions)
  positionsRef.current = savedPositions

  const toggleGroup = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const clientsById = useMemo(
    () => new Map(filtered.clients.map((c) => [c.id, c])),
    [filtered.clients],
  )

  // Mapear cada cliente visible a su nodo padre (AP o Router)
  const clientGroups = useMemo(() => {
    const visibleApIds = new Set(filtered.accessPoints.map((a) => a.id))
    const visibleRouterIds = new Set(filtered.routers.map((r) => r.id))
    const explicitClientParent = new Map<string, string>()

    for (const l of filtered.links) {
      if (l.target_type === 'client' && l.source_type !== 'client') {
        explicitClientParent.set(l.target_id, makeNodeKey(l.source_type, l.source_id))
      } else if (l.source_type === 'client' && l.target_type !== 'client') {
        explicitClientParent.set(l.source_id, makeNodeKey(l.target_type, l.target_id))
      }
    }

    const groups = new Map<string, { parentKey: string | null; parentLabel: string; clients: SnapshotClient[] }>()
    const apById = new Map(filtered.accessPoints.map((a) => [a.id, a]))
    const routerById = new Map(filtered.routers.map((r) => [r.id, r]))

    for (const c of filtered.clients) {
      let parentKey = explicitClientParent.get(c.id) ?? null
      if (!parentKey && c.access_point_id && visibleApIds.has(c.access_point_id)) {
        parentKey = makeNodeKey('ap', c.access_point_id)
      } else if (!parentKey && c.router_id && visibleRouterIds.has(c.router_id)) {
        parentKey = makeNodeKey('router', c.router_id)
      }
      const groupKey = parentKey ? `group:${parentKey}` : 'group:unassigned'
      const parentLabel = parentKey
        ? parentKey.startsWith('ap:')
          ? apById.get(parentKey.slice(3))?.name ?? 'AP'
          : routerById.get(parentKey.slice(7))?.name ?? 'Router'
        : 'Sin asignar'
      const entry = groups.get(groupKey) ?? { parentKey, parentLabel, clients: [] }
      entry.clients.push(c)
      groups.set(groupKey, entry)
    }
    return groups
  }, [filtered])

  // Si el usuario enfoca un cliente cuyo grupo está colapsado, expandir automáticamente ese grupo
  useEffect(() => {
    if (!focusTarget || !focusTarget.key.startsWith('client:')) return
    const cid = focusTarget.key.slice(7)
    for (const [groupKey, group] of clientGroups.entries()) {
      if (group.clients.some((c) => c.id === cid)) {
        setExpandedGroups((prev) => (prev.has(groupKey) ? prev : new Set(prev).add(groupKey)))
        break
      }
    }
  }, [focusTarget, clientGroups])

  // Construir nodos y aristas para React Flow
  const { computedNodes, computedEdges } = useMemo(() => {
    const dir = filters.layoutDirection
    const selectedNodeKey = selection?.kind === 'node' ? makeNodeKey(selection.nodeType, selection.id) : null
    const selectedLinkId = selection?.kind === 'link' ? selection.id : null

    const statusByKey = new Map<string, string>()
    const geoByKey = new Map<string, [number, number]>()
    const apById = new Map(filtered.accessPoints.map((a) => [a.id, a]))

    const rawNodes: Node[] = []

    for (const lb of filtered.loadBalancers) {
      const id = makeNodeKey('load_balancer', lb.id)
      statusByKey.set(id, lb.status)
      if (lb.latitude != null && lb.longitude != null) geoByKey.set(id, [lb.latitude, lb.longitude])
      rawNodes.push({
        id,
        type: 'loadBalancer',
        position: { x: 0, y: 0 },
        selected: selectedNodeKey === id,
        data: { lb, direction: dir, editing, highlighted: selectedNodeKey === id, isLight } satisfies LbNodeData,
      })
    }

    for (const router of filtered.routers) {
      const id = makeNodeKey('router', router.id)
      statusByKey.set(id, router.status)
      if (router.latitude != null && router.longitude != null) geoByKey.set(id, [router.latitude, router.longitude])
      rawNodes.push({
        id,
        type: 'router',
        position: { x: 0, y: 0 },
        selected: selectedNodeKey === id,
        data: { router, direction: dir, editing, highlighted: selectedNodeKey === id, isLight } satisfies RouterNodeData,
      })
    }

    for (const ap of filtered.accessPoints) {
      const id = makeNodeKey('ap', ap.id)
      statusByKey.set(id, ap.status)
      if (ap.latitude != null && ap.longitude != null) geoByKey.set(id, [ap.latitude, ap.longitude])
      rawNodes.push({
        id,
        type: 'accessPoint',
        position: { x: 0, y: 0 },
        selected: selectedNodeKey === id,
        data: { ap, direction: dir, editing, highlighted: selectedNodeKey === id, isLight } satisfies ApNodeData,
      })
    }

    const rawEdges: Edge[] = []

    // Enlaces entre equipos de infraestructura (excluyendo cliente, que va en grupos)
    for (const link of filtered.links) {
      if (link.source_type === 'client' || link.target_type === 'client') continue
      const source = makeNodeKey(link.source_type, link.source_id)
      const target = makeNodeKey(link.target_type, link.target_id)
      const s1 = statusByKey.get(source) ?? 'unknown'
      const s2 = statusByKey.get(target) ?? 'unknown'
      let healthy: TopologyEdgeData['healthy'] = 'unknown'
      if (s1 === 'offline' || s2 === 'offline') healthy = 'offline'
      else if (s1 === 'degraded' || s2 === 'degraded' || s1 === 'tunnel_down' || s2 === 'tunnel_down') healthy = 'degraded'
      else if (s1 === 'online' || s2 === 'online') healthy = 'online'

      // Etiqueta inteligente del enlace
      let labelText = link.label
      if (!labelText) {
        const parts: string[] = []
        if (link.kind === 'ptp') {
          const apA = link.source_type === 'ap' ? apById.get(link.source_id) : undefined
          const apB = link.target_type === 'ap' ? apById.get(link.target_id) : undefined
          const freq = apA?.frequency_mhz ?? apB?.frequency_mhz
          const sig = apA?.signal_dbm ?? apB?.signal_dbm
          if (freq) parts.push(`${freq} MHz`)
          if (sig != null) parts.push(`${sig.toFixed(0)} dBm`)
          const g1 = geoByKey.get(source)
          const g2 = geoByKey.get(target)
          if (g1 && g2) parts.push(formatDistance(haversineMeters(g1, g2)))
        } else if (link.kind === 'uplink') {
          parts.push('Uplink')
        }
        labelText = parts.join(' · ') || null
      }

      rawEdges.push({
        id: link.id,
        source,
        target,
        type: 'topology',
        selected: selectedLinkId === link.id,
        data: {
          kind: link.kind,
          derived: link.derived,
          labelText,
          showLabel: filters.showLabels,
          healthy,
          animatedFlow: filters.showTraffic && healthy === 'online',
          isLight,
        } satisfies TopologyEdgeData,
      })
    }

    // Grupos de clientes colapsables + clientes individuales si el grupo está expandido
    if (filters.layers.clients) {
      for (const [groupKey, group] of clientGroups.entries()) {
        const expanded = expandedGroups.has(groupKey)
        const onlineCount = group.clients.filter((c) => c.connection_online === true).length
        const suspendedCount = group.clients.filter((c) => !c.active).length

        rawNodes.push({
          id: groupKey,
          type: 'clientGroup',
          position: { x: 0, y: 0 },
          data: {
            groupKey,
            parentLabel: group.parentLabel,
            totalCount: group.clients.length,
            onlineCount,
            suspendedCount,
            expanded,
            onToggleExpand: toggleGroup,
            direction: dir,
            editing,
            isLight,
          } satisfies ClientGroupNodeData,
        })

        if (group.parentKey && filters.layers.links) {
          rawEdges.push({
            id: `edge:${groupKey}`,
            source: group.parentKey,
            target: groupKey,
            type: 'topology',
            selectable: false,
            data: {
              kind: filters.medium === 'fiber' ? 'fiber' : 'ap',
              derived: true,
              isGroupEdge: true,
              showLabel: false,
              healthy: onlineCount > 0 ? 'online' : 'unknown',
              isLight,
            } satisfies TopologyEdgeData,
          })
        }

        if (expanded) {
          const shownClients = group.clients.slice(0, 40)
          for (const client of shownClients) {
            const cid = makeNodeKey('client', client.id)
            rawNodes.push({
              id: cid,
              type: 'client',
              position: { x: 0, y: 0 },
              selected: selectedNodeKey === cid,
              data: {
                client,
                direction: dir,
                editing,
                highlighted: selectedNodeKey === cid,
                isLight,
              } satisfies ClientNodeData,
            })
            if (filters.layers.links) {
              rawEdges.push({
                id: `edge:${groupKey}:${cid}`,
                source: groupKey,
                target: cid,
                type: 'topology',
                selectable: false,
                data: {
                  kind: client.medium === 'fiber' ? 'fiber' : 'ap',
                  derived: true,
                  isGroupEdge: true,
                  showLabel: false,
                  healthy: client.connection_online === true ? 'online' : client.connection_online === false ? 'offline' : 'unknown',
                  isLight,
                } satisfies TopologyEdgeData,
              })
            }
          }
        }
      }
    }

    const laidOut = computeDagreLayout(rawNodes, rawEdges, dir, positionsRef.current)
    return { computedNodes: laidOut, computedEdges: rawEdges }
  }, [filtered, filters, editing, selection, clientGroups, expandedGroups, toggleGroup, layoutNonce, isLight])

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges)

  useEffect(() => {
    setNodes(computedNodes)
  }, [computedNodes, setNodes])

  useEffect(() => {
    setEdges(computedEdges)
  }, [computedEdges, setEdges])

  // Ajuste inicial automático cuando cargan los primeros nodos
  useEffect(() => {
    if (!didInitialFit.current && computedNodes.length > 0) {
      didInitialFit.current = true
      requestAnimationFrame(() => {
        rf.fitView({ padding: 0.16, duration: 350 })
      })
    }
  }, [computedNodes.length, rf])

  // Re-encuadrar automáticamente cuando el usuario selecciona o limpia un filtro (Sitio / Router / Medio)
  const prevFilterFitKey = useRef(filterFitKey)
  useEffect(() => {
    if (prevFilterFitKey.current === filterFitKey) return
    prevFilterFitKey.current = filterFitKey
    if (computedNodes.length === 0) return
    const t = setTimeout(() => {
      rf.fitView({ padding: 0.18, duration: 400 })
    }, 60)
    return () => clearTimeout(t)
  }, [filterFitKey, computedNodes.length, rf])

  // Re-encuadrar cuando se solicita auto-layout explícito
  useEffect(() => {
    if (layoutNonce > 0) {
      requestAnimationFrame(() => {
        rf.fitView({ padding: 0.16, duration: 400 })
      })
    }
  }, [layoutNonce, rf])

  // Enfocar nodo desde buscador, alertas o vista dividida
  useEffect(() => {
    if (!focusTarget) return
    const timer = setTimeout(() => {
      const targetNode = rf.getNode(focusTarget.key)
      if (!targetNode) return
      const w = targetNode.measured?.width ?? 230
      const h = targetNode.measured?.height ?? 100
      rf.setCenter(targetNode.position.x + w / 2, targetNode.position.y + h / 2, {
        zoom: 1.12,
        duration: 450,
      })
    }, 80)
    return () => clearTimeout(timer)
  }, [focusTarget, rf])

  // Tecla Delete para eliminar enlace guardado seleccionado en modo edición
  useEffect(() => {
    if (!editing || selection?.kind !== 'link') return
    const linkObj = filtered.links.find((l) => l.id === selection.id)
    if (!linkObj || linkObj.derived) return
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if ((e.key === 'Delete' || e.key === 'Backspace') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
        onDeleteLink(linkObj.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, selection, filtered.links, onDeleteLink])

  const handleNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      const next = {
        ...positionsRef.current,
        [node.id]: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
      }
      onPositionsChange(next)
    },
    [onPositionsChange],
  )

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!editing || !conn.source || !conn.target) return
      if (conn.source.startsWith('group:') || conn.target.startsWith('group:')) return
      const src = parseNodeKey(conn.source)
      const dst = parseNodeKey(conn.target)
      if (!src || !dst) return
      if (src.type === dst.type && src.id === dst.id) return
      const kind = inferLinkKind(src, dst, clientsById)
      onCreateLink(src, dst, kind)
    },
    [editing, clientsById, onCreateLink],
  )

  const allGroupsExpanded = clientGroups.size > 0 && expandedGroups.size >= clientGroups.size

  return (
    <div
      ref={canvasContainerRef}
      className={`relative h-full w-full transition-colors duration-200 ${
        isLight ? 'canvas-theme-light bg-[#f1f5f9]' : 'bg-[#070b14]'
      }`}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        nodeTypes={TOPOLOGY_NODE_TYPES}
        edgeTypes={TOPOLOGY_EDGE_TYPES}
        nodesDraggable={!presentation}
        nodesConnectable={editing && !presentation}
        elementsSelectable={!presentation}
        onNodeClick={(_, node) => {
          if (presentation || node.id.startsWith('group:')) return
          const ref = parseNodeKey(node.id)
          if (ref) onSelect({ kind: 'node', nodeType: ref.type, id: ref.id })
        }}
        onEdgeClick={(_, edge) => {
          if (presentation || edge.id.startsWith('edge:')) return
          onSelect({ kind: 'link', id: edge.id })
        }}
        onPaneClick={() => {
          if (!presentation) onSelect(null)
        }}
        minZoom={0.15}
        maxZoom={2.2}
        proOptions={{ hideAttribution: true }}
        className={isLight ? 'light' : 'dark'}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={22}
          size={1.25}
          color={isLight ? '#cbd5e1' : '#1e293b'}
        />
        <Controls position="bottom-left" showInteractive={false} />
        <MiniMap
          position="bottom-right"
          pannable
          zoomable
          nodeColor={(n) => {
            if (n.type === 'loadBalancer') return '#8b5cf6'
            if (n.type === 'router') return '#3b82f6'
            if (n.type === 'accessPoint') return '#f97316'
            if (n.type === 'clientGroup') return '#10b981'
            return '#22c55e'
          }}
          maskColor={isLight ? 'rgba(241, 245, 249, 0.72)' : 'rgba(7, 11, 20, 0.72)'}
        />
      </ReactFlow>

      {/* Banner de ayuda en modo edición */}
      {editing && !presentation && (
        <div
          className={`pointer-events-none absolute bottom-14 left-1/2 z-20 -translate-x-1/2 rounded-full border px-4 py-1.5 text-[11px] font-medium shadow-lg backdrop-blur-md ${
            isLight
              ? 'border-amber-500/50 bg-amber-50/95 text-amber-900'
              : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
          }`}
        >
          Modo edición: arrastra nodos para organizar el lienzo o conecta puertos entre equipos para enlazarlos.
        </div>
      )}

      {/* Acciones rápidas del lienzo + Selector de tema Oscuro / Claro / Sistema */}
      {!presentation && (
        <div className="absolute bottom-3 left-14 z-20 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onRequestAutoLayout}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium shadow-lg backdrop-blur-md transition-colors ${
              isLight
                ? 'border-slate-300 bg-white/95 text-slate-800 hover:bg-slate-100'
                : 'border-border/70 bg-card/90 text-foreground hover:bg-secondary/80'
            }`}
            title="Reorganizar jerarquía automáticamente"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-brand-400" />
            <span className="hidden sm:inline">Auto-organizar</span>
          </button>

          {clientGroups.size > 0 && (
            <button
              type="button"
              onClick={() =>
                setExpandedGroups(allGroupsExpanded ? new Set() : new Set(clientGroups.keys()))
              }
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium shadow-lg backdrop-blur-md transition-colors ${
                isLight
                  ? 'border-slate-300 bg-white/95 text-slate-800 hover:bg-slate-100'
                  : 'border-border/70 bg-card/90 text-foreground hover:bg-secondary/80'
              }`}
            >
              <Users className="h-3.5 w-3.5 text-emerald-500" />
              <span className="hidden sm:inline">{allGroupsExpanded ? 'Colapsar clientes' : 'Expandir clientes'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => rf.fitView({ padding: 0.16, duration: 350 })}
            className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium shadow-lg backdrop-blur-md transition-colors ${
              isLight
                ? 'border-slate-300 bg-white/95 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                : 'border-border/70 bg-card/90 text-muted-foreground hover:bg-secondary/80 hover:text-foreground'
            }`}
            title="Encuadrar toda la topología"
          >
            <Maximize className="h-3.5 w-3.5" />
          </button>

          {/* Selector de tema del lienzo: Oscuro | Claro | Sistema */}
          <div
            className={`flex items-center rounded-lg border p-0.5 shadow-lg backdrop-blur-md ${
              isLight ? 'border-slate-300 bg-white/95' : 'border-border/70 bg-card/90'
            }`}
            title="Tema del lienzo"
          >
            {(
              [
                { id: 'dark', label: 'Oscuro', icon: Moon },
                { id: 'light', label: 'Claro', icon: Sun },
                { id: 'system', label: 'Sistema', icon: Monitor },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon
              const active = canvasTheme === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onCanvasThemeChange(opt.id)}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : isLight
                        ? 'text-slate-600 hover:text-slate-900'
                        : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span className="hidden md:inline">{opt.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Estado vacío */}
      {computedNodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className={`rounded-xl border px-6 py-5 text-center backdrop-blur-md ${
              isLight ? 'border-slate-300 bg-white/90 text-slate-900' : 'border-border/60 bg-card/80 text-foreground'
            }`}
          >
            <p className="text-sm font-semibold">No hay nodos visibles con los filtros actuales</p>
            <p className={`mt-1 text-xs ${isLight ? 'text-slate-500' : 'text-muted-foreground'}`}>
              Ajusta las capas o el sitio seleccionado para visualizar tu topología de red.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

export function TopologyCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <TopologyCanvasInner {...props} />
    </ReactFlowProvider>
  )
}
