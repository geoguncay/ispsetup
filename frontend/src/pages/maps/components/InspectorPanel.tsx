import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { SectorCoveragePatch } from '../geo/SectorCoverageLayer'
import { type LinkKind, type NodeType, type SelectionTarget, type SnapshotAccessPoint, type SnapshotLink, type TopologySnapshot } from '../types'
import { LoadBalancerDetails } from './inspector/LoadBalancerDetails'
import { RouterDetails } from './inspector/RouterDetails'
import { AccessPointDetails } from './inspector/AccessPointDetails'
import { ClientDetails } from './inspector/ClientDetails'
import { LinkDetails } from './inspector/LinkDetails'

interface Props {
  selection: SelectionTarget
  snapshot: TopologySnapshot | undefined
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  liveCoverage?: Record<string, SectorCoveragePatch>
  onPreviewApCoverage?: (id: string, patch: SectorCoveragePatch) => void
  onUpdateApCoverage?: (
    id: string,
    patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
  ) => void
  onEditAp?: (ap: SnapshotAccessPoint) => void
  onUpdateLink?: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  onMaterializeLink?: (link: SnapshotLink) => void
  onOpenRfProfile?: () => void
  canOpenRfProfile?: boolean
  movingNodeKey?: string | null
  onStartMoveNode?: (type: NodeType, id: string, name: string) => void
  isAdmin?: boolean
  saving?: boolean
}

export function InspectorPanel({
  selection,
  snapshot,
  onClose,
  onFocusNode,
  liveCoverage,
  onPreviewApCoverage,
  onUpdateApCoverage,
  onEditAp,
  onUpdateLink,
  onMaterializeLink,
  onOpenRfProfile,
  canOpenRfProfile = false,
  movingNodeKey = null,
  onStartMoveNode,
  isAdmin = false,
  saving = false,
}: Props) {
  // En móvil se puede minimizar: solo queda visible la cabecera (las demás secciones se ocultan con CSS)
  const [minimized, setMinimized] = useState(false)
  if (!selection || !snapshot) return null

  return (
    <aside
      className={`absolute inset-x-2 bottom-2 top-auto z-[550] max-h-[68dvh] flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-md animate-fade-in md:inset-x-auto md:left-auto md:right-3 md:top-[68px] md:bottom-3 md:max-h-none md:w-80 lg:w-96 md:rounded-xl ${
        minimized ? 'max-md:[&>*:nth-child(n+3)]:hidden' : ''
      }`}
    >
      <div className="relative flex shrink-0 justify-center pt-2 pb-0.5 md:hidden">
        <div className="h-1 w-10 rounded-full bg-border/80" />
        <button
          type="button"
          onClick={() => setMinimized((v) => !v)}
          className="absolute right-2 top-1 rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
          aria-label={minimized ? 'Expandir inspector' : 'Minimizar inspector'}
          title={minimized ? 'Expandir inspector' : 'Minimizar inspector'}
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${minimized ? 'rotate-180' : ''}`} />
        </button>
      </div>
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
          saving={saving}
          onClose={onClose}
          onFocusNode={onFocusNode}
          livePatch={liveCoverage?.[selection.id]}
          onPreviewCoverage={onPreviewApCoverage}
          onUpdateCoverage={onUpdateApCoverage}
          onEdit={onEditAp}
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
          onMaterialize={onMaterializeLink}
          onOpenRfProfile={canOpenRfProfile ? onOpenRfProfile : undefined}
        />
      )}
    </aside>
  )
}

