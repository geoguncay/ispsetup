/**
 * Puntos temporales y línea guía al trazar un nuevo enlace PtP.
 */
import { CircleMarker, Polyline, Tooltip } from 'react-leaflet'
import { bearingDeg } from '../../radio/geo'
import { formatDistance, haversineMeters } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoPtpDraftSectionProps {
  ptpHoverPos: [number, number] | null
  geoTool: GeoMapViewProps['geoTool']
  ptpDraftAp: GeoMapViewProps['ptpDraftAp']
  ptpDraftStation: GeoMapViewProps['ptpDraftStation']
}

export function GeoPtpDraftSection({ ptpHoverPos, geoTool, ptpDraftAp, ptpDraftStation }: GeoPtpDraftSectionProps) {
  return (
    <>
      {/* Puntos temporales y línea guía en vivo al trazar un nuevo enlace PtP */}
      {geoTool === 'add-ptp' && ptpDraftAp && !ptpDraftStation && ptpHoverPos && (
        <>
          <Polyline
            positions={[[ptpDraftAp.lat, ptpDraftAp.lng], ptpHoverPos]}
            pane="rf-links-pane"
            pathOptions={{ color: '#2dd4bf', weight: 2.5, dashArray: '6 5', opacity: 0.9 }}
            interactive={false}
          />
          <CircleMarker
            center={[(ptpDraftAp.lat + ptpHoverPos[0]) / 2, (ptpDraftAp.lng + ptpHoverPos[1]) / 2]}
            radius={1}
            pane="rf-links-pane"
            pathOptions={{ opacity: 0, fillOpacity: 0 }}
            interactive={false}
          >
            <Tooltip permanent direction="top" offset={[0, -6]} className="noc-map-tooltip">
              {formatDistance(haversineMeters([ptpDraftAp.lat, ptpDraftAp.lng], ptpHoverPos))} ·{' '}
              {Math.round(bearingDeg([ptpDraftAp.lat, ptpDraftAp.lng], ptpHoverPos))}°
            </Tooltip>
          </CircleMarker>
        </>
      )}
      {geoTool === 'add-ptp' && ptpDraftAp && (
        <CircleMarker
          center={[ptpDraftAp.lat, ptpDraftAp.lng]}
          radius={9}
          pathOptions={{ color: '#f97316', fillColor: '#f97316', fillOpacity: 0.75 }}
        />
      )}
      {geoTool === 'add-ptp' && ptpDraftStation && (
        <CircleMarker
          center={[ptpDraftStation.lat, ptpDraftStation.lng]}
          radius={9}
          pathOptions={{ color: '#0d9488', fillColor: '#0d9488', fillOpacity: 0.75 }}
        />
      )}
    </>
  )
}
