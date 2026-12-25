/**
 * Mutaciones de enlaces, nodos y cobertura RF del mapa (sobre el snapshot de topología).
 */
import { useCallback, Dispatch, SetStateAction } from 'react'
import type { SectorCoveragePatch } from '../geo/SectorCoverageLayer'
import type { LinkKind, NodeRef, NodeType, SelectionTarget, SnapshotAccessPoint, SnapshotLink } from '../types'
import { extractApiError } from '../utils/mapHelpers'
import type { MapSnapshotQuery, ShowToast } from './useGeoDraftFlow'
export interface MapMutationsDeps {
  snap: MapSnapshotQuery
  showToast: ShowToast
  setSelection: Dispatch<SetStateAction<SelectionTarget>>
  setEditingAp: Dispatch<SetStateAction<SnapshotAccessPoint | null>>
  setLiveCoverage: Dispatch<SetStateAction<Record<string, SectorCoveragePatch>>>
  confirm: (message: string) => Promise<boolean>
}

export function useMapMutations({ snap, showToast, setSelection, setEditingAp, setLiveCoverage, confirm }: MapMutationsDeps) {
  // Mutaciones de enlaces y nodos
  const handleCreateLink = useCallback(
    (source: NodeRef, target: NodeRef, kind: LinkKind) => {
      snap.createLink.mutate(
        {
          kind,
          source_type: source.type,
          source_id: source.id,
          target_type: target.type,
          target_id: target.id,
        },
        {
          onSuccess: (created) => {
            setSelection({ kind: 'link', id: created.id })
            showToast('ok', 'Conexión creada')
          },
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo crear el enlace')),
        },
      )
    },
    [snap.createLink, showToast, setSelection],
  )

  const handleUpdateLink = useCallback(
    (id: string, patch: { kind?: LinkKind; label?: string | null }) => {
      snap.updateLink.mutate(
        { id, ...patch },
        {
          onSuccess: () => showToast('ok', 'Enlace actualizado'),
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo actualizar el enlace')),
        },
      )
    },
    [snap.updateLink, showToast],
  )

  const handleDeleteLink = useCallback(
    async (id: string) => {
      if (!(await confirm('¿Eliminar este enlace?'))) return
      snap.deleteLink.mutate(id, {
        onSuccess: () => {
          setSelection((cur) => (cur?.kind === 'link' && cur.id === id ? null : cur))
          showToast('ok', 'Enlace eliminado')
        },
        onError: (err) => showToast('err', extractApiError(err, 'No se pudo eliminar el enlace')),
      })
    },
    [snap.deleteLink, showToast, setSelection, confirm],
  )

  const handleMaterializeLink = useCallback(
    (link: SnapshotLink) => {
      handleCreateLink(
        { type: link.source_type, id: link.source_id },
        { type: link.target_type, id: link.target_id },
        link.kind,
      )
    },
    [handleCreateLink],
  )

  const handleMoveLocation = useCallback(
    async (type: NodeType, id: string, latitude: number, longitude: number, onSettled?: () => void) => {
      // Si se cancela, se revierte la posición visual sin guardar nada
      if (!(await confirm(`¿Mover a la nueva ubicación (${latitude.toFixed(5)}, ${longitude.toFixed(5)})?`))) {
        onSettled?.()
        return
      }
      snap.moveLocation.mutate(
        { type, id, latitude, longitude },
        {
          onSuccess: () => showToast('ok', 'Ubicación actualizada'),
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo mover la ubicación')),
          onSettled,
        },
      )
    },
    [snap.moveLocation, showToast, confirm],
  )

  const handlePreviewApCoverage = useCallback((id: string, patch: SectorCoveragePatch) => {
    setLiveCoverage((prev) => ({ ...prev, [id]: patch }))
  }, [setLiveCoverage])

  const handleUpdateApCoverage = useCallback(
    (
      id: string,
      patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
      onSettled?: () => void,
    ) => {
      snap.updateAp.mutate(
        { id, ...patch },
        {
          onSuccess: () => showToast('ok', 'Parámetros del AP actualizados'),
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo actualizar el AP')),
          onSettled: () => {
            setLiveCoverage((prev) => {
              if (!(id in prev)) return prev
              const next = { ...prev }
              delete next[id]
              return next
            })
            onSettled?.()
          },
        },
      )
    },
    [snap.updateAp, showToast, setLiveCoverage],
  )

  const handleDeleteAp = useCallback(
    async (ap: SnapshotAccessPoint) => {
      if (!(await confirm(`¿Eliminar el equipo "${ap.name}" y sus enlaces?`))) return
      snap.deleteAp.mutate(ap.id, {
        onSuccess: () => {
          setSelection(null)
          setEditingAp(null)
          showToast('ok', 'AP eliminado')
        },
        onError: (err) => showToast('err', extractApiError(err, 'No se pudo eliminar el AP')),
      })
    },
    [snap.deleteAp, showToast, setSelection, setEditingAp, confirm],
  )

  return {
    handleCreateLink,
    handleUpdateLink,
    handleDeleteLink,
    handleMaterializeLink,
    handleMoveLocation,
    handlePreviewApCoverage,
    handleUpdateApCoverage,
    handleDeleteAp,
  }
}
