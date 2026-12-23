/**
 * APs y estaciones PtP individuales o desplegados en abanico.
 */
import { Dispatch, SetStateAction } from 'react'
import L from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'
import { nocApIcon } from '../nocIcons'
import { makeNodeKey, type SnapshotAccessPoint } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoAccessPointsSectionProps {
  closeTowerOverlays: () => void
  coordByKey: Map<string, [number, number]>
  geoAps: SnapshotAccessPoint[]
  selectedNodeKey: string | null
  activeMarkerDrag: { key: string; startPos: [number, number]; startRotation?: number } | null
  spiderPositions: Map<string, [number, number]>
  setTowerSheetClusterId: Dispatch<SetStateAction<string | null>>
  clearLive: (key: string) => void
  isInfraVisibleIndividually: (key: string) => boolean
  movingNodeKey: string | null
  setActiveMarkerDrag: Dispatch<SetStateAction<{ key: string; startPos: [number, number]; startRotation?: number } | null>>
  setLiveDrag: Dispatch<SetStateAction<Record<string, [number, number]>>>
  spiderfiedKeys: Set<string>
  rotationOf: (ap: SnapshotAccessPoint) => number
  selectedPtpNodeKeys: Set<string>
  filtered: GeoMapViewProps['filtered']
  editing: GeoMapViewProps['editing']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  onMoveLocation: GeoMapViewProps['onMoveLocation']
  movingNode: GeoMapViewProps['movingNode']
  onCancelMoving: GeoMapViewProps['onCancelMoving']
  geoTool: GeoMapViewProps['geoTool']
}

export function GeoAccessPointsSection({ closeTowerOverlays, coordByKey, geoAps, selectedNodeKey, activeMarkerDrag, spiderPositions, setTowerSheetClusterId, clearLive, isInfraVisibleIndividually, movingNodeKey, setActiveMarkerDrag, setLiveDrag, spiderfiedKeys, rotationOf, selectedPtpNodeKeys, filtered, editing, presentation, onSelect, onMoveLocation, movingNode, onCancelMoving, geoTool }: GeoAccessPointsSectionProps) {
  return (
    <>
      {/* APs y Estaciones PtP (individuales o desplegados en abanico) */}
      {geoAps.map((ap) => {
        const key = makeNodeKey('ap', ap.id)
        if (!isInfraVisibleIndividually(key)) return null
        const realPos = coordByKey.get(key)
        if (!realPos) return null
        const displayPos = spiderPositions.get(key) ?? realPos
        const isSpiderfied = spiderfiedKeys.has(key)
        const isPtp = filtered.ptpApIds.has(ap.id)
        const isSelectedNode = selectedNodeKey === key
        const isSelectedPtpEnd = selectedPtpNodeKeys.has(key)
        const isMoving = movingNodeKey === key
        const isDraggingThis = activeMarkerDrag?.key === key
        const canDrag =
          !presentation &&
          ((editing && geoTool === 'select') || isMoving || isSelectedNode || isSelectedPtpEnd || isSpiderfied)
        const currentRotation = rotationOf(ap)
        const iconRotation =
          isDraggingThis && activeMarkerDrag.startRotation != null
            ? activeMarkerDrag.startRotation
            : currentRotation
        const markerPos = isDraggingThis ? activeMarkerDrag.startPos : displayPos
        const zOffset = isMoving
          ? 920
          : isDraggingThis || isSelectedNode || isSelectedPtpEnd
            ? 860
            : isSpiderfied
              ? 810
              : editing && isPtp
                ? 420
                : 200

        return (
          <Marker
            key={key}
            position={markerPos}
            icon={nocApIcon(
              ap.role,
              ap.status,
              iconRotation,
              isSelectedNode || isSelectedPtpEnd || isMoving,
              canDrag,
            )}
            draggable={canDrag}
            zIndexOffset={zOffset}
            eventHandlers={{
              click: (e) => {
                L.DomEvent.stopPropagation(e)
                if (!presentation && geoTool === 'select' && !movingNode) {
                  if (isSpiderfied) setTowerSheetClusterId(null)
                  else closeTowerOverlays()
                  onSelect({ kind: 'node', nodeType: 'ap', id: ap.id })
                }
              },
              dragstart: () => {
                setActiveMarkerDrag({ key, startPos: displayPos, startRotation: currentRotation })
              },
              drag: (e) => {
                const ll = e.target.getLatLng()
                setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
              },
              dragend: (e) => {
                const ll = e.target.getLatLng()
                setActiveMarkerDrag(null)
                closeTowerOverlays()
                setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                onMoveLocation('ap', ap.id, ll.lat, ll.lng, () => clearLive(key))
                if (isMoving) onCancelMoving()
              },
            }}
          >
            <Tooltip direction="top" offset={[0, -20]} className="noc-map-tooltip">
              {ap.name}
              {ap.signal_dbm != null ? ` · ${ap.signal_dbm.toFixed(0)} dBm` : ''}
              {canDrag ? ' · Arrastra para mover' : ''}
            </Tooltip>
          </Marker>
        )
      })}
    </>
  )
}
