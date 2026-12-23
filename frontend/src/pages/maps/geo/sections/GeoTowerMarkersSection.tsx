/**
 * Marcadores de torres y grupos de equipos colocalizados.
 */
import { Dispatch, SetStateAction } from 'react'
import L from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'
import { nocTowerClusterIcon } from '../nocIcons'
import type { GeoMapViewProps, InfraCluster, InfraGrouping } from '../geoTypes'
interface GeoTowerMarkersSectionProps {
  closeTowerOverlays: () => void
  activeSpiderCluster: InfraCluster | null
  activeSheetCluster: InfraCluster | null
  infraGrouping: InfraGrouping
  setContextMenu: Dispatch<SetStateAction<{ lat: number; lng: number } | null>>
  setSpiderfiedClusterId: Dispatch<SetStateAction<string | null>>
  setTowerSheetClusterId: Dispatch<SetStateAction<string | null>>
  isLight: GeoMapViewProps['isLight']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  movingNode: GeoMapViewProps['movingNode']
  geoTool: GeoMapViewProps['geoTool']
}

export function GeoTowerMarkersSection({ closeTowerOverlays, activeSpiderCluster, activeSheetCluster, infraGrouping, setContextMenu, setSpiderfiedClusterId, setTowerSheetClusterId, isLight, presentation, onSelect, movingNode, geoTool }: GeoTowerMarkersSectionProps) {
  return (
    <>
      {/* Marcadores de Torres / Grupos de equipos colocalizados */}
      {infraGrouping.clusters
        .filter((cluster) => cluster.id !== activeSpiderCluster?.id)
        .map((cluster) => {
          const previewNames = cluster.items
            .slice(0, 4)
            .map((i) => i.name)
            .join(', ')
          const more = cluster.items.length > 4 ? ` +${cluster.items.length - 4}` : ''
          return (
            <Marker
              key={cluster.id}
              position={cluster.center}
              icon={nocTowerClusterIcon(
                cluster.items.length,
                cluster.worstStatus,
                cluster.offlineCount,
                cluster.typeColors,
                isLight,
              )}
              zIndexOffset={cluster.offlineCount > 0 ? 380 : 350}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (presentation || geoTool !== 'select' || movingNode) return
                  setContextMenu(null)
                  onSelect(null)
                  if (activeSpiderCluster?.id === cluster.id && activeSheetCluster?.id === cluster.id) {
                    closeTowerOverlays()
                  } else {
                    setSpiderfiedClusterId(cluster.id)
                    setTowerSheetClusterId(cluster.id)
                  }
                },
              }}
            >
              <Tooltip direction="top" offset={[0, -24]} className="noc-map-tooltip">
                <div>
                  <strong>{cluster.label}</strong> · {cluster.items.length} equipos
                  {cluster.offlineCount > 0 ? ` (${cluster.offlineCount} caídos)` : ''}
                </div>
                <div className="opacity-80">
                  {previewNames}
                  {more}
                </div>
              </Tooltip>
            </Marker>
          )
        })}
    </>
  )
}
