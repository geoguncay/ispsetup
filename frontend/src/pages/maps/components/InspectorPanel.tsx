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

