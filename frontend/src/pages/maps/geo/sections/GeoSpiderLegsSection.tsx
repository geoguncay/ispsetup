/**
 * Líneas radiales y hub central de una torre abierta en abanico.
 */
import L from 'leaflet'
import { Marker, Polyline, Tooltip } from 'react-leaflet'
import { nocSpiderHubIcon } from '../nocIcons'
import type { GeoMapViewProps, InfraCluster } from '../geoTypes'
interface GeoSpiderLegsSectionProps {
  closeTowerOverlays: () => void
  activeSpiderCluster: InfraCluster | null
  spiderPositions: Map<string, [number, number]>
  isLight: GeoMapViewProps['isLight']
}

export function GeoSpiderLegsSection({ closeTowerOverlays, activeSpiderCluster, spiderPositions, isLight }: GeoSpiderLegsSectionProps) {
  return (
    <>
      {/* Líneas radiales (spider legs) y hub central cuando una torre está abierta en abanico */}
      {activeSpiderCluster && (
        <>
          {activeSpiderCluster.items.map((item) => {
            const spiderPos = spiderPositions.get(item.key)
            if (!spiderPos) return null
            return (
              <Polyline
                key={`spider-leg:${item.key}`}
                positions={[item.pos, spiderPos]}
                pane="rf-links-pane"
                pathOptions={{
                  color: isLight ? '#0284c7' : '#38bdf8',
                  weight: 1.6,
                  opacity: 0.78,
                  dashArray: '4 4',
                }}
                interactive={false}
              />
            )
          })}
          <Marker
            position={activeSpiderCluster.center}
            icon={nocSpiderHubIcon(isLight)}
            zIndexOffset={790}
            eventHandlers={{
              click: (e) => {
                L.DomEvent.stopPropagation(e)
                closeTowerOverlays()
              },
            }}
          >
            <Tooltip direction="top" offset={[0, -14]} className="noc-map-tooltip">
              Cerrar torre ({activeSpiderCluster.label})
            </Tooltip>
          </Marker>
        </>
      )}
    </>
  )
}
