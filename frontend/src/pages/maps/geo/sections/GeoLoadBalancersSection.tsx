/**
 * Balanceadores individuales o desplegados en abanico.
 */
import { Dispatch, SetStateAction } from 'react'
import L from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'
import { nocLoadBalancerIcon } from '../nocIcons'
import { makeNodeKey, SnapshotLoadBalancer } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoLoadBalancersSectionProps {
  closeTowerOverlays: () => void
  coordByKey: Map<string, [number, number]>
  geoLbs: SnapshotLoadBalancer[]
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
  editing: GeoMapViewProps['editing']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  onMoveLocation: GeoMapViewProps['onMoveLocation']
  movingNode: GeoMapViewProps['movingNode']
  onCancelMoving: GeoMapViewProps['onCancelMoving']
  geoTool: GeoMapViewProps['geoTool']
  isAdmin: GeoMapViewProps['isAdmin']
}

export function GeoLoadBalancersSection({ closeTowerOverlays, coordByKey, geoLbs, selectedNodeKey, activeMarkerDrag, spiderPositions, setTowerSheetClusterId, clearLive, isInfraVisibleIndividually, movingNodeKey, setActiveMarkerDrag, setLiveDrag, spiderfiedKeys, editing, presentation, onSelect, onMoveLocation, movingNode, onCancelMoving, geoTool, isAdmin }: GeoLoadBalancersSectionProps) {
  return (
    <>
      {/* Balanceadores (individuales o desplegados en abanico) */}
      {geoLbs.map((lb) => {
        const key = makeNodeKey('load_balancer', lb.id)
        if (!isInfraVisibleIndividually(key)) return null
        const realPos = coordByKey.get(key)
        if (!realPos) return null
        const displayPos = spiderPositions.get(key) ?? realPos
        const isSpiderfied = spiderfiedKeys.has(key)
        const isDraggingThis = activeMarkerDrag?.key === key
        const canDrag =
          !presentation && isAdmin && ((editing && geoTool === 'select') || movingNodeKey === key || isSpiderfied)
        const markerPos = isDraggingThis ? activeMarkerDrag.startPos : displayPos

        return (
          <Marker
            key={key}
            position={markerPos}
            icon={nocLoadBalancerIcon(lb.status, selectedNodeKey === key || movingNodeKey === key)}
            draggable={canDrag}
            zIndexOffset={movingNodeKey === key ? 900 : isSpiderfied || selectedNodeKey === key ? 820 : 300}
            eventHandlers={{
              click: (e) => {
                L.DomEvent.stopPropagation(e)
                if (!presentation && geoTool === 'select' && !movingNode) {
                  if (isSpiderfied) setTowerSheetClusterId(null)
                  else closeTowerOverlays()
                  onSelect({ kind: 'node', nodeType: 'load_balancer', id: lb.id })
                }
              },
              dragstart: () => {
                setActiveMarkerDrag({ key, startPos: displayPos })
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
                onMoveLocation('load_balancer', lb.id, ll.lat, ll.lng, () => clearLive(key))
                if (movingNodeKey === key) onCancelMoving()
              },
            }}
          >
            <Tooltip direction="top" offset={[0, -22]} className="noc-map-tooltip">
              {lb.name}
              {canDrag ? ' · Arrastra para mover' : ''}
            </Tooltip>
          </Marker>
        )
      })}
    </>
  )
}
