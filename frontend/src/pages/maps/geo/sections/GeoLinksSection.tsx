/**
 * Enlaces geográficos anclados a las coordenadas reales.
 */
import { Fragment } from 'react'
import L from 'leaflet'
import { CircleMarker, Polyline, Tooltip } from 'react-leaflet'
import { bearingDeg } from '../../radio/geo'
import { formatDistance, haversineMeters, LINK_KIND_COLOR, makeNodeKey, signalColor, type SnapshotAccessPoint } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoLinksSectionProps {
  closeTowerOverlays: () => void
  coordByKey: Map<string, [number, number]>
  darkTilesActive: boolean
  activeMarkerDrag: { key: string; startPos: [number, number]; startRotation?: number } | null
  apById: Map<string, SnapshotAccessPoint>
  selectedLinkId: string | null
  statusByKey: Map<string, string>
  filtered: GeoMapViewProps['filtered']
  editing: GeoMapViewProps['editing']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  movingNode: GeoMapViewProps['movingNode']
  geoTool: GeoMapViewProps['geoTool']
  /** Animar el flujo de tráfico sobre los enlaces en línea */
  animateTraffic: boolean
}

export function GeoLinksSection({ closeTowerOverlays, coordByKey, darkTilesActive, activeMarkerDrag, apById, selectedLinkId, statusByKey, filtered, editing, presentation, onSelect, movingNode, geoTool, animateTraffic }: GeoLinksSectionProps) {
  return (
    <>
      {/* Enlaces geográficos (siempre anclados a las coordenadas GPS reales) */}
      {filtered.links.map((l) => {
        const kA = makeNodeKey(l.source_type, l.source_id)
        const kB = makeNodeKey(l.target_type, l.target_id)
        const posA = coordByKey.get(kA)
        const posB = coordByKey.get(kB)
        if (!posA || !posB) return null

        const isSelected = selectedLinkId === l.id
        const stA = statusByKey.get(kA)
        const stB = statusByKey.get(kB)
        const apA = l.source_type === 'ap' ? apById.get(l.source_id) : undefined
        const apB = l.target_type === 'ap' ? apById.get(l.target_id) : undefined

        let color = LINK_KIND_COLOR[l.kind] ?? '#22c55e'
        if (stA === 'offline' || stB === 'offline') color = '#ef4444'
        else if (stA === 'degraded' || stB === 'degraded') color = '#f59e0b'
        else if (l.kind === 'ptp' && (apA?.signal_dbm != null || apB?.signal_dbm != null)) {
          color = signalColor(apA?.signal_dbm ?? apB?.signal_dbm)
        }
        if (isSelected) color = '#38bdf8'

        const isClientLink = l.source_type === 'client' || l.target_type === 'client'
        // Igual que en topología: no animar si un extremo está fuera de línea o degradado.
        // Los clientes no tienen estado en el mapa, así que no bloquean la animación.
        const flowing =
          animateTraffic && stA !== 'offline' && stB !== 'offline' && stA !== 'degraded' && stB !== 'degraded'
        const weight = isSelected ? 4.2 : l.kind === 'ptp' || l.kind === 'uplink' ? 3.2 : isClientLink ? 2.4 : 2.8
        const casingColor = isSelected ? '#ffffff' : darkTilesActive ? '#020617' : '#ffffff'
        const distStr = formatDistance(haversineMeters(posA, posB))
        const isBeingDragged =
          l.kind === 'ptp' && (activeMarkerDrag?.key === kA || activeMarkerDrag?.key === kB)
        const azDeg = isBeingDragged ? Math.round(bearingDeg(posA, posB)) : null
        const midPos: [number, number] = [(posA[0] + posB[0]) / 2, (posA[1] + posB[1]) / 2]
        const tooltipText =
          l.label || (l.kind === 'ptp' ? `${distStr}${apA?.frequency_mhz ? ` · ${apA.frequency_mhz} MHz` : ''}` : distStr)

        return (
          <Fragment key={l.id}>
            <Polyline
              positions={[posA, posB]}
              pane="rf-links-pane"
              pathOptions={{
                color: casingColor,
                weight: weight + 2.6,
                opacity: isSelected || isBeingDragged ? 0.95 : 0.85,
                lineCap: 'round',
              }}
              interactive={false}
            />
            {/* Línea continua; con tráfico activo usa el mismo flujo animado que topología */}
            <Polyline
              positions={[posA, posB]}
              pane="rf-links-pane"
              className={flowing ? 'geo-edge-flow' : undefined}
              pathOptions={{
                color: isBeingDragged ? '#38bdf8' : color,
                weight: isBeingDragged ? 4 : weight,
                opacity: 0.98,
                dashArray: flowing ? '8 5' : undefined,
                lineCap: 'round',
              }}
              interactive={false}
            />
            {isBeingDragged && (
              <CircleMarker
                center={midPos}
                radius={1}
                pane="rf-links-pane"
                pathOptions={{ opacity: 0, fillOpacity: 0 }}
                interactive={false}
              >
                <Tooltip permanent direction="top" offset={[0, -6]} className="noc-map-tooltip">
                  {distStr} · {azDeg}°
                </Tooltip>
              </CircleMarker>
            )}
            {!presentation && geoTool === 'select' && !movingNode && (
              <Polyline
                positions={[posA, posB]}
                pane="rf-links-pane"
                pathOptions={{ color: '#000', weight: editing ? 8 : 16, opacity: 0 }}
                eventHandlers={{
                  click: (e) => {
                    L.DomEvent.stopPropagation(e)
                    closeTowerOverlays()
                    onSelect({ kind: 'link', id: l.id })
                  },
                }}
              >
                <Tooltip sticky direction="top" className="noc-map-tooltip">
                  {tooltipText}
                </Tooltip>
              </Polyline>
            )}
          </Fragment>
        )
      })}
    </>
  )
}
