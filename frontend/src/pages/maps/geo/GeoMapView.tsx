/**
 * GeoMapView — Mapa geográfico NOC a pantalla completa.
 * Coordina capas de tiles, conos RF editables, enlaces, agrupación híbrida por torre
 * (abanico spiderfy + lista rápida), marcadores, menú contextual y controles HUD.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { List, X } from 'lucide-react'
import { CircleMarker, MapContainer, Marker, Pane, Polyline, TileLayer, Tooltip } from 'react-leaflet'
import { MarkerCluster } from '../MarkerCluster'
import { DEFAULT_CENTER } from '../mapTypes'
import { bearingDeg } from '../radio/geo'
import { GeoContextMenu } from './GeoContextMenu'
import { MapAutoFit, MapAutoResize, MapClickBridge, MapFocusFly, MapInstanceBridge } from './GeoMapControllers'
import { GeoMapControls, type MovingNodeTarget } from './GeoMapControls'
import { GeoTowerSheet } from './GeoTowerSheet'
import { fitMapToPoints } from './geoFit'
import {
  computeSpiderfyPositions,
  groupNearbyInfra,
  type InfraDeviceItem,
} from './infraGrouping'
import { MAP_TILE_CONFIG } from './mapTiles'
import {
  nocApIcon,
  nocClientIcon,
  nocLoadBalancerIcon,
  nocRouterIcon,
  nocSpiderHubIcon,
  nocTowerClusterIcon,
} from './nocIcons'
import { SectorCoverageLayer, type SectorCoveragePatch } from './SectorCoverageLayer'
import {
  formatDistance,
  haversineMeters,
  LINK_KIND_COLOR,
  makeNodeKey,
  signalColor,
  type CanvasTheme,
  type MapFiltersState,
  type MapStyle,
  type NodeType,
  type SelectionTarget,
  type SnapshotAccessPoint,
} from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

export type GeoTool = 'select' | 'add-ap' | 'add-ptp'
export type { MovingNodeTarget }

interface Props {
  filtered: FilteredTopology
  filters: MapFiltersState
  mapStyle: MapStyle
  mapTheme: CanvasTheme
  onMapThemeChange: (t: CanvasTheme) => void
  isLight: boolean
  editing: boolean
  presentation: boolean
  selection: SelectionTarget
  onSelect: (target: SelectionTarget) => void
  onMoveLocation: (type: NodeType, id: string, lat: number, lng: number, onSettled?: () => void) => void
  onStartMoveNode: (type: NodeType, id: string, name: string) => void
  onUpdateApCoverage: (id: string, patch: SectorCoveragePatch, onSettled?: () => void) => void
  movingNode: MovingNodeTarget | null
  onCancelMoving: () => void
  geoTool: GeoTool
  ptpDraftAp: { lat: number; lng: number } | null
  ptpDraftStation: { lat: number; lng: number } | null
  onMapClick: (lat: number, lng: number) => void
  onQuickAddAp: (lat: number, lng: number) => void
  onQuickAddPtp: (lat: number, lng: number) => void
  focusTarget: { key: string; nonce: number } | null
  filterFitKey: string
  fallbackFitPoint?: [number, number] | null
  mapContainerRef?: React.RefObject<HTMLDivElement | null>
  isAdmin: boolean
}

export function GeoMapView({
  filtered,
  filters,
  mapStyle,
  mapTheme,
  onMapThemeChange,
  isLight,
  editing,
  presentation,
  selection,
  onSelect,
  onMoveLocation,
  onStartMoveNode,
  onUpdateApCoverage,
  movingNode,
  onCancelMoving,
  geoTool,
  ptpDraftAp,
  ptpDraftStation,
  onMapClick,
  onQuickAddAp,
  onQuickAddPtp,
  focusTarget,
  filterFitKey,
  fallbackFitPoint = null,
  mapContainerRef,
  isAdmin,
}: Props) {
  const internalRef = useRef<HTMLDivElement>(null)
  const containerRef = mapContainerRef ?? internalRef
  const mapRef = useRef<L.Map | null>(null)
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null)
  const [mapZoom, setMapZoom] = useState(12)
  const [liveDrag, setLiveDrag] = useState<Record<string, [number, number]>>({})
  // Congelar posición/rotación del marcador activamente arrastrado para que Leaflet no pierda el drag
  const [activeMarkerDrag, setActiveMarkerDrag] = useState<{
    key: string
    startPos: [number, number]
    startRotation?: number
  } | null>(null)
  const [ptpHoverPos, setPtpHoverPos] = useState<[number, number] | null>(null)
  const [liveCoverage, setLiveCoverage] = useState<Record<string, SectorCoveragePatch>>({})
  const [contextMenu, setContextMenu] = useState<{ lat: number; lng: number } | null>(null)
  const [spiderfiedClusterId, setSpiderfiedClusterId] = useState<string | null>(null)
  const [towerSheetClusterId, setTowerSheetClusterId] = useState<string | null>(null)
  const [prevMedium, setPrevMedium] = useState(filters.medium)

  if (prevMedium !== filters.medium) {
    setPrevMedium(filters.medium)
    if (contextMenu) setContextMenu(null)
    if (spiderfiedClusterId) setSpiderfiedClusterId(null)
    if (towerSheetClusterId) setTowerSheetClusterId(null)
  }

  useEffect(() => {
    if (!spiderfiedClusterId && !towerSheetClusterId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSpiderfiedClusterId(null)
        setTowerSheetClusterId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [spiderfiedClusterId, towerSheetClusterId])

  const tile = MAP_TILE_CONFIG[mapStyle] ?? MAP_TILE_CONFIG.streets
  const darkTilesActive = Boolean(tile.darkTileFilter) || (!isLight && (mapStyle === 'streets' || mapStyle === 'topo'))
  const allowRadioContextMenu = !presentation && filters.medium !== 'fiber'
  const selectedNodeKey = selection?.kind === 'node' ? makeNodeKey(selection.nodeType, selection.id) : null
  const movingNodeKey = movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null
  const selectedLinkId = selection?.kind === 'link' ? selection.id : null

  const selectedPtpNodeKeys = useMemo(() => {
    const keys = new Set<string>()
    if (!selectedLinkId) return keys
    const link = filtered.links.find((l) => l.id === selectedLinkId)
    if (link && link.kind === 'ptp') {
      keys.add(makeNodeKey(link.source_type, link.source_id))
      keys.add(makeNodeKey(link.target_type, link.target_id))
    }
    return keys
  }, [filtered.links, selectedLinkId])

  const geoLbs = useMemo(
    () => filtered.loadBalancers.filter((x) => x.latitude != null && x.longitude != null),
    [filtered.loadBalancers],
  )
  const geoRouters = useMemo(
    () => filtered.routers.filter((x) => x.latitude != null && x.longitude != null),
    [filtered.routers],
  )
  const geoAps = useMemo(
    () => filtered.accessPoints.filter((x) => x.latitude != null && x.longitude != null),
    [filtered.accessPoints],
  )
  const geoClients = useMemo(
    () => filtered.clients.filter((x) => x.latitude != null && x.longitude != null),
    [filtered.clients],
  )

  const coordByKey = useMemo(() => {
    const posOf = (key: string, lat: number | null, lng: number | null): [number, number] | null => {
      if (liveDrag[key]) return liveDrag[key]
      if (lat == null || lng == null) return null
      return [lat, lng]
    }
    const map = new Map<string, [number, number]>()
    for (const lb of geoLbs) {
      const k = makeNodeKey('load_balancer', lb.id)
      const p = posOf(k, lb.latitude, lb.longitude)
      if (p) map.set(k, p)
    }
    for (const r of geoRouters) {
      const k = makeNodeKey('router', r.id)
      const p = posOf(k, r.latitude, r.longitude)
      if (p) map.set(k, p)
    }
    for (const a of geoAps) {
      const k = makeNodeKey('ap', a.id)
      const p = posOf(k, a.latitude, a.longitude)
      if (p) map.set(k, p)
    }
    for (const c of geoClients) {
      const k = makeNodeKey('client', c.id)
      const p = posOf(k, c.latitude, c.longitude)
      if (p) map.set(k, p)
    }
    return map
  }, [geoLbs, geoRouters, geoAps, geoClients, liveDrag])

  const fitPoints = useMemo(() => Array.from(coordByKey.values()), [coordByKey])
  const apById = useMemo(() => new Map(geoAps.map((a) => [a.id, a])), [geoAps])

  const statusByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const lb of geoLbs) map.set(makeNodeKey('load_balancer', lb.id), lb.status)
    for (const r of geoRouters) map.set(makeNodeKey('router', r.id), r.status)
    for (const a of geoAps) map.set(makeNodeKey('ap', a.id), a.status)
    return map
  }, [geoLbs, geoRouters, geoAps])

  // Agrupación híbrida de infraestructura cercana o colocalizada según el zoom actual
  const infraItems = useMemo<InfraDeviceItem[]>(() => {
    const out: InfraDeviceItem[] = []
    for (const lb of geoLbs) {
      const key = makeNodeKey('load_balancer', lb.id)
      const pos = coordByKey.get(key)
      if (!pos) continue
      out.push({
        key,
        nodeType: 'load_balancer',
        id: lb.id,
        name: lb.name,
        sub: lb.lan_ip || lb.ip,
        kindLabel: 'Balanceador',
        status: lb.status,
        siteName: lb.site_name,
        isPtp: false,
        pos,
      })
    }
    for (const r of geoRouters) {
      const key = makeNodeKey('router', r.id)
      const pos = coordByKey.get(key)
      if (!pos) continue
      out.push({
        key,
        nodeType: 'router',
        id: r.id,
        name: r.name,
        sub: r.lan_ip || r.ip,
        kindLabel: 'Router',
        status: r.status,
        siteName: r.site_name,
        isPtp: false,
        pos,
      })
    }
    for (const ap of geoAps) {
      const key = makeNodeKey('ap', ap.id)
      const pos = coordByKey.get(key)
      if (!pos) continue
      const isPtp = filtered.ptpApIds.has(ap.id)
      out.push({
        key,
        nodeType: 'ap',
        id: ap.id,
        name: ap.name,
        sub: ap.ip ?? (ap.signal_dbm != null ? `${ap.signal_dbm.toFixed(0)} dBm` : null),
        kindLabel: ap.role === 'station' ? 'Estación PtP' : isPtp ? 'AP PtP' : 'AP Sector',
        status: ap.status,
        siteName: ap.site_name,
        isPtp,
        pos,
      })
    }
    return out
  }, [geoLbs, geoRouters, geoAps, coordByKey, filtered.ptpApIds])

  const activeDragKey = activeMarkerDrag?.key ?? null
  const pinnedInfraKeys = useMemo(() => {
    const pinned = new Set<string>()
    if (selectedNodeKey) pinned.add(selectedNodeKey)
    if (movingNodeKey) pinned.add(movingNodeKey)
    if (activeDragKey) pinned.add(activeDragKey)
    for (const k of selectedPtpNodeKeys) pinned.add(k)
    return pinned
  }, [selectedNodeKey, movingNodeKey, activeDragKey, selectedPtpNodeKeys])

  const infraGrouping = useMemo(
    () => groupNearbyInfra(infraItems, mapZoom, pinnedInfraKeys, 38),
    [infraItems, mapZoom, pinnedInfraKeys],
  )

  const activeSpiderCluster =
    !presentation && spiderfiedClusterId
      ? infraGrouping.clusterById.get(spiderfiedClusterId) ?? null
      : null
  const activeSheetCluster =
    !presentation && towerSheetClusterId
      ? infraGrouping.clusterById.get(towerSheetClusterId) ?? null
      : null

  const spiderPositions = useMemo(
    () => (activeSpiderCluster ? computeSpiderfyPositions(activeSpiderCluster, mapZoom) : new Map<string, [number, number]>()),
    [activeSpiderCluster, mapZoom],
  )

  const spiderfiedKeys = useMemo(
    () => new Set(activeSpiderCluster ? activeSpiderCluster.items.map((it) => it.key) : []),
    [activeSpiderCluster],
  )

  const isInfraVisibleIndividually = (key: string) =>
    infraGrouping.standaloneKeys.has(key) || spiderfiedKeys.has(key)

  // Orientación dinámica de un AP: si pertenece a un PtP apunta a su pareja
  const rotationOf = (ap: SnapshotAccessPoint): number => {
    const ptp = filtered.links.find(
      (l) =>
        l.kind === 'ptp' &&
        l.source_type === 'ap' &&
        l.target_type === 'ap' &&
        (l.source_id === ap.id || l.target_id === ap.id),
    )
    if (ptp) {
      const peerId = ptp.source_id === ap.id ? ptp.target_id : ptp.source_id
      const from = coordByKey.get(makeNodeKey('ap', ap.id))
      const to = coordByKey.get(makeNodeKey('ap', peerId))
      if (from && to) return bearingDeg(from, to)
    }
    if (liveCoverage[ap.id]) return liveCoverage[ap.id].rotation_deg
    return ap.rotation_deg ?? 0
  }

  const clearLive = (key: string) =>
    setLiveDrag((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })

  const clearLiveCoverage = (apId: string) =>
    setLiveCoverage((prev) => {
      const next = { ...prev }
      delete next[apId]
      return next
    })

  const closeTowerOverlays = () => {
    setSpiderfiedClusterId(null)
    setTowerSheetClusterId(null)
  }

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full ${isLight ? 'map-theme-light bg-[#f1f5f9]' : 'bg-[#060911]'} ${
        darkTilesActive ? 'noc-dark-tiles' : ''
      } ${movingNode ? 'cursor-crosshair' : ''}`}
    >
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={12}
        zoomControl={false}
        scrollWheelZoom
        style={{ height: '100%', width: '100%', zIndex: 10 }}
      >
        <TileLayer
          key={mapStyle}
          attribution={tile.attribution}
          url={tile.url}
          maxZoom={tile.maxZoom}
          crossOrigin="anonymous"
        />
        {tile.overlayUrl && (
          <TileLayer
            key={`${mapStyle}-overlay`}
            url={tile.overlayUrl}
            maxZoom={tile.maxZoom}
            crossOrigin="anonymous"
          />
        )}

        <MapInstanceBridge mapRef={mapRef} onZoomChange={setMapZoom} />
        <MapAutoResize containerRef={containerRef} />
        <MapAutoFit points={fitPoints} filterKey={filterFitKey} fallbackPoint={fallbackFitPoint} />
        <MapClickBridge
          enabled={!presentation && (editing || geoTool !== 'select' || Boolean(movingNode))}
          allowContextMenu={allowRadioContextMenu}
          trackHover={!presentation && geoTool === 'add-ptp' && Boolean(ptpDraftAp) && !ptpDraftStation}
          onClearContextMenu={() => {
            setContextMenu(null)
            closeTowerOverlays()
          }}
          onHover={setPtpHoverPos}
          onContextMenu={(lat, lng) => {
            closeTowerOverlays()
            setContextMenu({ lat, lng })
          }}
          onClick={(lat, lng) => {
            if (movingNode) {
              const key = makeNodeKey(movingNode.type, movingNode.id)
              setLiveDrag((p) => ({ ...p, [key]: [lat, lng] }))
              onMoveLocation(movingNode.type, movingNode.id, lat, lng, () => clearLive(key))
              onCancelMoving()
              return
            }
            if (geoTool === 'select') {
              onSelect(null)
            } else {
              onMapClick(lat, lng)
            }
          }}
        />
        <MapFocusFly focusTarget={focusTarget} coordByKey={coordByKey} />

        {/* Panes dedicados: cobertura RF (250), contorno punteado del cono (320) y líneas de enlace (450) */}
        <Pane name="rf-coverage-pane" style={{ zIndex: 250 }} />
        <Pane name="rf-sector-outline-pane" style={{ zIndex: 320 }} />
        <Pane name="rf-links-pane" style={{ zIndex: 450 }} />

        {/* Cobertura RF sectorial (Weak → Strong + contorno punteado + handles en edición) */}
        {geoAps
          .filter((ap) => {
            if (filtered.ptpApIds.has(ap.id)) return false
            const key = makeNodeKey('ap', ap.id)
            return filters.showSectors || (editing && !presentation && selectedNodeKey === key)
          })
          .map((ap) => {
            const key = makeNodeKey('ap', ap.id)
            const pos = coordByKey.get(key)
            if (!pos) return null
            const isSelected = selectedNodeKey === key
            const isEditable = editing && isSelected && !presentation && geoTool === 'select' && !movingNode
            return (
              <SectorCoverageLayer
                key={`sector:${ap.id}`}
                ap={ap}
                lat={pos[0]}
                lng={pos[1]}
                mapStyle={mapStyle}
                isDarkTiles={darkTilesActive}
                selected={isSelected}
                editable={isEditable}
                overrideCoverage={liveCoverage[ap.id] ?? null}
                onSelect={() => {
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    closeTowerOverlays()
                    onSelect({ kind: 'node', nodeType: 'ap', id: ap.id })
                  }
                }}
                onPreviewCoverage={(patch) => setLiveCoverage((prev) => ({ ...prev, [ap.id]: patch }))}
                onCommitCoverage={(patch) => {
                  setLiveCoverage((prev) => ({ ...prev, [ap.id]: patch }))
                  onUpdateApCoverage(ap.id, patch, () => clearLiveCoverage(ap.id))
                }}
              />
            )
          })}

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
                  dashArray: l.derived ? '6 5' : undefined,
                  lineCap: 'round',
                }}
                interactive={false}
              />
              <Polyline
                positions={[posA, posB]}
                pane="rf-links-pane"
                pathOptions={{
                  color: isBeingDragged ? '#38bdf8' : color,
                  weight: isBeingDragged ? 4 : weight,
                  opacity: 0.98,
                  dashArray: l.derived ? '6 5' : undefined,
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
                  setSpiderfiedClusterId(null)
                },
              }}
            >
              <Tooltip direction="top" offset={[0, -14]} className="noc-map-tooltip">
                Cerrar abanico ({activeSpiderCluster.label})
              </Tooltip>
            </Marker>
          </>
        )}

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
                    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768
                    if (isMobile) {
                      setSpiderfiedClusterId(null)
                      setTowerSheetClusterId((cur) => (cur === cluster.id ? null : cluster.id))
                    } else {
                      setTowerSheetClusterId(null)
                      setSpiderfiedClusterId((cur) => (cur === cluster.id ? null : cluster.id))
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

        {/* Menú contextual flotante al hacer clic derecho (solo radio / vista general) */}
        {contextMenu && allowRadioContextMenu && (
          <GeoContextMenu
            position={contextMenu}
            isLight={isLight}
            onClose={() => setContextMenu(null)}
            onQuickAddAp={onQuickAddAp}
            onQuickAddPtp={(lat, lng) => {
              setPtpHoverPos(null)
              onQuickAddPtp(lat, lng)
            }}
          />
        )}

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
                    closeTowerOverlays()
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
                  setSpiderfiedClusterId(null)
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

        {/* Routers (individuales o desplegados en abanico) */}
        {geoRouters.map((r) => {
          const key = makeNodeKey('router', r.id)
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
              icon={nocRouterIcon(r.status, selectedNodeKey === key || movingNodeKey === key)}
              draggable={canDrag}
              zIndexOffset={movingNodeKey === key ? 900 : isSpiderfied || selectedNodeKey === key ? 820 : 250}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    closeTowerOverlays()
                    onSelect({ kind: 'node', nodeType: 'router', id: r.id })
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
                  setSpiderfiedClusterId(null)
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                  onMoveLocation('router', r.id, ll.lat, ll.lng, () => clearLive(key))
                  if (movingNodeKey === key) onCancelMoving()
                },
              }}
            >
              <Tooltip direction="top" offset={[0, -22]} className="noc-map-tooltip">
                {r.name}
                {canDrag ? ' · Arrastra para mover' : ''}
              </Tooltip>
            </Marker>
          )
        })}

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
                    closeTowerOverlays()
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
                  setSpiderfiedClusterId(null)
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
      </MapContainer>

      {/* Píldora flotante cuando una torre está abierta en abanico (permite cambiar a Lista rápida) */}
      {activeSpiderCluster && !activeSheetCluster && !presentation && (
        <div
          className={`absolute top-[60px] sm:top-[68px] left-1/2 z-[520] -translate-x-1/2 flex items-center gap-2 rounded-full border px-3 py-1 text-xs shadow-xl backdrop-blur-md animate-fade-in ${
            isLight
              ? 'border-slate-300 bg-white/95 text-slate-800'
              : 'border-sky-500/40 bg-card/95 text-foreground'
          }`}
        >
          <span className="font-semibold">{activeSpiderCluster.label}</span>
          <span className="font-mono text-[10px] text-muted-foreground">
            ({activeSpiderCluster.items.length})
          </span>
          <button
            type="button"
            onClick={() => setTowerSheetClusterId(activeSpiderCluster.id)}
            className="flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/25 transition-colors"
          >
            <List className="h-3 w-3" /> Lista
          </button>
          <button
            type="button"
            onClick={() => setSpiderfiedClusterId(null)}
            className="rounded-full p-0.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            title="Cerrar abanico (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Lista rápida flotante de equipos de la torre (bottom sheet en móvil / panel compacto en escritorio) */}
      {activeSheetCluster && !presentation && (
        <GeoTowerSheet
          cluster={activeSheetCluster}
          isAdmin={isAdmin}
          isSpiderfied={activeSpiderCluster?.id === activeSheetCluster.id}
          onSelectDevice={(type, id) => {
            closeTowerOverlays()
            onSelect({ kind: 'node', nodeType: type, id })
          }}
          onStartMoveNode={(type, id, name) => {
            closeTowerOverlays()
            onStartMoveNode(type, id, name)
          }}
          onOpenSpiderfy={() => {
            setSpiderfiedClusterId(activeSheetCluster.id)
            setTowerSheetClusterId(null)
          }}
          onClose={() => setTowerSheetClusterId(null)}
        />
      )}

      <GeoMapControls
        mapTheme={mapTheme}
        onMapThemeChange={onMapThemeChange}
        isLight={isLight}
        presentation={presentation}
        movingNode={movingNode}
        showRfLegend={filters.showSectors && geoAps.some((ap) => !filtered.ptpApIds.has(ap.id))}
        onCancelMoving={onCancelMoving}
        onZoomIn={() => mapRef.current?.zoomIn()}
        onZoomOut={() => mapRef.current?.zoomOut()}
        onFocusAll={() => {
          if (mapRef.current) {
            fitMapToPoints(mapRef.current, fitPoints, fallbackFitPoint, true)
          }
        }}
      />
    </div>
  )
}
