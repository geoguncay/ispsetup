/**
 * Cobertura RF sectorial: conos, contornos y handles en edición.
 */
import { SectorCoverageLayer } from '../SectorCoverageLayer'
import { makeNodeKey, type SnapshotAccessPoint } from '../../types'
import type { GeoMapViewProps } from '../geoTypes'
interface GeoRfCoverageSectionProps {
  closeTowerOverlays: () => void
  coordByKey: Map<string, [number, number]>
  darkTilesActive: boolean
  geoAps: SnapshotAccessPoint[]
  rotationOf: (ap: SnapshotAccessPoint) => number
  selectedNodeKey: string | null
  filtered: GeoMapViewProps['filtered']
  filters: GeoMapViewProps['filters']
  mapStyle: GeoMapViewProps['mapStyle']
  editing: GeoMapViewProps['editing']
  presentation: GeoMapViewProps['presentation']
  onSelect: GeoMapViewProps['onSelect']
  liveCoverage: GeoMapViewProps['liveCoverage']
  onPreviewApCoverage: GeoMapViewProps['onPreviewApCoverage']
  onUpdateApCoverage: GeoMapViewProps['onUpdateApCoverage']
  movingNode: GeoMapViewProps['movingNode']
  geoTool: GeoMapViewProps['geoTool']
}

export function GeoRfCoverageSection({ closeTowerOverlays, coordByKey, darkTilesActive, geoAps, rotationOf, selectedNodeKey, filtered, filters, mapStyle, editing, presentation, onSelect, liveCoverage, onPreviewApCoverage, onUpdateApCoverage, movingNode, geoTool }: GeoRfCoverageSectionProps) {
  return (
    <>
      {/* Cobertura RF sectorial (Weak → Strong + contorno punteado + handles en edición) */}
      {geoAps
        .filter((ap) => {
          const key = makeNodeKey('ap', ap.id)
          return (
            filters.showSectors ||
            Boolean(liveCoverage[ap.id]) ||
            (editing && !presentation && selectedNodeKey === key)
          )
        })
        .map((ap) => {
          const key = makeNodeKey('ap', ap.id)
          const pos = coordByKey.get(key)
          if (!pos) return null
          const isSelected = selectedNodeKey === key
          // En un PtP el rumbo lo marca la pareja: el cono se muestra pero no se gira a mano
          const isPtp = filtered.ptpApIds.has(ap.id)
          const isEditable = editing && isSelected && !presentation && geoTool === 'select' && !movingNode && !isPtp
          return (
            <SectorCoverageLayer
              key={`sector:${ap.id}`}
              ap={{ ...ap, rotation_deg: rotationOf(ap) }}
              lat={pos[0]}
              lng={pos[1]}
              mapStyle={mapStyle}
              isDarkTiles={darkTilesActive}
              selected={isSelected}
              editable={isEditable}
              opacity={filters.sectorOpacity}
              invertPalette={filters.sectorInvertPalette}
              overrideCoverage={liveCoverage[ap.id] ?? null}
              onSelect={() => {
                if (!presentation && geoTool === 'select' && !movingNode) {
                  closeTowerOverlays()
                  onSelect({ kind: 'node', nodeType: 'ap', id: ap.id })
                }
              }}
              onPreviewCoverage={(patch) => onPreviewApCoverage(ap.id, patch)}
              onCommitCoverage={(patch) => {
                onPreviewApCoverage(ap.id, patch)
                onUpdateApCoverage(ap.id, patch)
              }}
            />
          )
        })}
    </>
  )
}
