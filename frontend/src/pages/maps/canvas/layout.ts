/**
 * Motor de auto-layout jerárquico con Dagre para el lienzo de topología.
 */
import dagre from '@dagrejs/dagre'
import type { Edge, Node } from '@xyflow/react'
import type { LayoutDirection } from '../types'

const NODE_DIMENSIONS: Record<string, { width: number; height: number }> = {
  loadBalancer: { width: 236, height: 102 },
  router: { width: 232, height: 102 },
  accessPoint: { width: 236, height: 108 },
  clientGroup: { width: 204, height: 66 },
  client: { width: 196, height: 64 },
}

export function computeDagreLayout(
  nodes: Node[],
  edges: Edge[],
  direction: LayoutDirection = 'TB',
  savedPositions?: Record<string, { x: number; y: number }> | null,
): Node[] {
  const g = new dagre.graphlib.Graph()
  g.setDefaultEdgeLabel(() => ({}))
  g.setGraph({
    rankdir: direction,
    nodesep: direction === 'TB' ? 46 : 36,
    ranksep: direction === 'TB' ? 92 : 116,
    marginx: 40,
    marginy: 40,
  })

  for (const node of nodes) {
    const dim = NODE_DIMENSIONS[node.type ?? 'router'] ?? { width: 220, height: 96 }
    g.setNode(node.id, { width: dim.width, height: dim.height })
  }

  const nodeIds = new Set(nodes.map((n) => n.id))
  for (const edge of edges) {
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
      g.setEdge(edge.source, edge.target)
    }
  }

  dagre.layout(g)

  return nodes.map((node) => {
    const saved = savedPositions?.[node.id]
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      return { ...node, position: { x: saved.x, y: saved.y } }
    }
    const dim = NODE_DIMENSIONS[node.type ?? 'router'] ?? { width: 220, height: 96 }
    const pos = g.node(node.id)
    if (!pos) return node
    return {
      ...node,
      position: {
        x: Math.round(pos.x - dim.width / 2),
        y: Math.round(pos.y - dim.height / 2),
      },
    }
  })
}
