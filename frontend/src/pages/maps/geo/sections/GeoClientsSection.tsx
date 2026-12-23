/**
 * Clientes: fuera del cluster en edición o al moverlos.
 */
import { RefObject, Dispatch, SetStateAction } from 'react'
import L from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'
import { MarkerCluster } from '../../MarkerCluster'
import { nocClientIcon } from '../nocIcons'
import { makeNodeKey, SnapshotClient } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoClientsSectionProps {
  closeTowerOverlays: () => void
  coordByKey: Map<string, [number, number]>
  geoClients: SnapshotClient[]
  selectedNodeKey: string | null
  clearLive: (key: string) => void
  movingNodeKey: string | null
  setLiveDrag: Dispatch<SetStateAction<Record<string, [number, number]>>>
  clusterRef: RefObject<L.MarkerClusterGroup | null>
  editing: GeoMapViewProps['editing']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  onMoveLocation: GeoMapViewProps['onMoveLocation']
  movingNode: GeoMapViewProps['movingNode']
  onCancelMoving: GeoMapViewProps['onCancelMoving']
  geoTool: GeoMapViewProps['geoTool']
}

export function GeoClientsSection({ closeTowerOverlays, coordByKey, geoClients, selectedNodeKey, clearLive, movingNodeKey, setLiveDrag, clusterRef, editing, presentation, onSelect, onMoveLocation, movingNode, onCancelMoving, geoTool }: GeoClientsSectionProps) {
  return (
    <>
      {/* Clientes: fuera del cluster cuando están en modo edición o siendo movidos/seleccionados */}
      {(() => {
        const renderClientMarker = (c: (typeof geoClients)[number], elevated: boolean) => {
          const key = makeNodeKey('client', c.id)
          const pos = coordByKey.get(key)
          if (!pos) return null
          const isSelected = selectedNodeKey === key
          const isMoving = movingNodeKey === key
          const canDrag = !presentation && ((editing && geoTool === 'select') || isMoving || isSelected)
          return (
            <Marker
              key={key}
              position={pos}
              icon={nocClientIcon(c.active, c.connection_online, c.medium, isSelected, canDrag, isMoving)}
              draggable={canDrag}
              zIndexOffset={isMoving ? 1000 : isSelected ? 800 : elevated ? 500 : 100}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    closeTowerOverlays()
                    onSelect({ kind: 'node', nodeType: 'client', id: c.id })
                  }
                },
                drag: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                },
                dragend: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                  onMoveLocation('client', c.id, ll.lat, ll.lng, () => clearLive(key))
                  if (isMoving) onCancelMoving()
                },
              }}
            >
              <Tooltip direction="top" offset={[0, -12]} className="noc-map-tooltip">
                {c.full_name}
                {canDrag ? ' · Arrastra para mover' : ''}
              </Tooltip>
            </Marker>
          )
        }

        if (editing && geoTool === 'select' && !presentation) {
          return geoClients.map((c) => renderClientMarker(c, true))
        }

        const pinned = geoClients.filter((c) => {
          const k = makeNodeKey('client', c.id)
          return k === selectedNodeKey || k === movingNodeKey
        })
        const clustered = geoClients.filter((c) => {
          const k = makeNodeKey('client', c.id)
          return k !== selectedNodeKey && k !== movingNodeKey
        })

        return (
          <>
            <MarkerCluster clusterRef={clusterRef}>
              {clustered.map((c) => renderClientMarker(c, false))}
            </MarkerCluster>
            {pinned.map((c) => renderClientMarker(c, true))}
          </>
        )
      })()}
    </>
  )
}
