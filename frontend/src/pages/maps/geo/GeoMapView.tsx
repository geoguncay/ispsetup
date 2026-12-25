/**
 * GeoMapView — Mapa geográfico NOC a pantalla completa.
 * Coordina capas de tiles, conos RF editables, enlaces, agrupación híbrida por torre
 * (abanico spiderfy + lista rápida), marcadores, menú contextual y controles HUD.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Pane, TileLayer } from 'react-leaflet'
import { DEFAULT_CENTER } from '../mapTypes'
import { bearingDeg } from '../radio/geo'
import { GeoContextMenu } from './GeoContextMenu'
import { MapAutoFit, MapAutoResize, MapClickBridge, MapFocusFly, MapInstanceBridge, MapPanLock } from './GeoMapControllers'
import { GeoMapControls, type MovingNodeTarget } from './GeoMapControls'
import { GeoTowerSheet } from './GeoTowerSheet'
import { fitMapToPoints } from './geoFit'
import 'leaflet/dist/leaflet.css'
import { computeSpiderfyPositions, groupNearbyInfra, type InfraDeviceItem } from './infraGrouping'
import { MAP_TILE_CONFIG } from './mapTiles'
import { makeNodeKey, type SnapshotAccessPoint } from '../types'
import type { GeoMapViewProps } from './geoTypes'
import { GeoRfCoverageSection } from './sections/GeoRfCoverageSection'
import { GeoLinksSection } from './sections/GeoLinksSection'
import { GeoSpiderLegsSection } from './sections/GeoSpiderLegsSection'
import { GeoTowerMarkersSection } from './sections/GeoTowerMarkersSection'
import { GeoPtpDraftSection } from './sections/GeoPtpDraftSection'
import { GeoLoadBalancersSection } from './sections/GeoLoadBalancersSection'
import { GeoRoutersSection } from './sections/GeoRoutersSection'
import { GeoAccessPointsSection } from './sections/GeoAccessPointsSection'
import { GeoClientsSection } from './sections/GeoClientsSection'

export type { GeoTool } from './geoTypes'
export type { MovingNodeTarget }


export function GeoMapView({
  filtered,
  filters,
  onToggleInvertSectorPalette,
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
  liveCoverage,
  onPreviewApCoverage,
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
}: GeoMapViewProps) {
  const internalRef = useRef<HTMLDivElement>(null)
  const containerRef = mapContainerRef ?? internalRef
  const mapRef = useRef<L.Map | null>(null)
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null)
  const [mapZoom, setMapZoom] = useState(12)
  const [panLocked, setPanLocked] = useState(false)
  const [liveDrag, setLiveDrag] = useState<Record<string, [number, number]>>({})
  // Congelar posición/rotación del marcador activamente arrastrado para que Leaflet no pierda el drag
  const [activeMarkerDrag, setActiveMarkerDrag] = useState<{
    key: string
    startPos: [number, number]
    startRotation?: number
  } | null>(null)
  const [ptpHoverPos, setPtpHoverPos] = useState<[number, number] | null>(null)
  const [contextMenu, setContextMenu] = useState<{ lat: number; lng: number } | null>(null)
  const [spiderfiedClusterId, setSpiderfiedClusterId] = useState<string | null>(null)
  const [towerSheetClusterId, setTowerSheetClusterId] = useState<string | null>(null)
  const [prevMedium, setPrevMedium] = useState(filters.medium)
  const [prevFocusNonce, setPrevFocusNonce] = useState<number | null>(null)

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
  const apById = useMemo(() => new Map<string, SnapshotAccessPoint>(geoAps.map((a) => [a.id, a])), [geoAps])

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
        siteId: lb.site_id,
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
        siteId: r.site_id,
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
        siteId: ap.site_id,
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
    if (movingNodeKey) pinned.add(movingNodeKey)
    if (activeDragKey) pinned.add(activeDragKey)
    if (!spiderfiedClusterId) {
      for (const k of selectedPtpNodeKeys) pinned.add(k)
    }
    return pinned
  }, [movingNodeKey, activeDragKey, selectedPtpNodeKeys, spiderfiedClusterId])

  const infraGrouping = useMemo(
    () => groupNearbyInfra(infraItems, mapZoom, pinnedInfraKeys, 42),
    [infraItems, mapZoom, pinnedInfraKeys],
  )

  const resolveCluster = (clusterId: string | null) => {
    if (presentation || !clusterId) return null
    const direct = infraGrouping.clusterById.get(clusterId)
    if (direct) return direct
    const sampleKeys = clusterId.startsWith('tower:') ? clusterId.slice(6).split('|') : []
    for (const k of sampleKeys) {
      const found = infraGrouping.clusterByMemberKey.get(k)
      if (found) return found
    }
    return null
  }

  const activeSpiderCluster = resolveCluster(spiderfiedClusterId)
  const activeSheetCluster = resolveCluster(towerSheetClusterId)

  if (focusTarget && focusTarget.nonce !== prevFocusNonce) {
    setPrevFocusNonce(focusTarget.nonce)
    const targetCluster = infraGrouping.clusterByMemberKey.get(focusTarget.key)
    if (targetCluster) {
      setSpiderfiedClusterId(targetCluster.id)
      setTowerSheetClusterId(null)
    }
  }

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
    const peerId = filtered.ptpPeerByApId.get(ap.id)
    if (peerId) {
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

  const closeTowerOverlays = () => {
    setSpiderfiedClusterId(null)
    setTowerSheetClusterId(null)
  }

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full ${isLight ? 'map-theme-light bg-[#f1f5f9]' : 'bg-[#060911]'} ${darkTilesActive ? 'noc-dark-tiles' : ''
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
        <MapPanLock locked={panLocked} />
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

        <GeoRfCoverageSection
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          darkTilesActive={darkTilesActive}
          geoAps={geoAps}
          rotationOf={rotationOf}
          selectedNodeKey={selectedNodeKey}
          filtered={filtered}
          filters={filters}
          mapStyle={mapStyle}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          liveCoverage={liveCoverage}
          onPreviewApCoverage={onPreviewApCoverage}
          onUpdateApCoverage={onUpdateApCoverage}
          movingNode={movingNode}
          geoTool={geoTool}
        />

        <GeoLinksSection
          animateTraffic={filters.showTraffic}
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          darkTilesActive={darkTilesActive}
          activeMarkerDrag={activeMarkerDrag}
          apById={apById}
          selectedLinkId={selectedLinkId}
          statusByKey={statusByKey}
          filtered={filtered}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          movingNode={movingNode}
          geoTool={geoTool}
        />

        <GeoSpiderLegsSection
          closeTowerOverlays={closeTowerOverlays}
          activeSpiderCluster={activeSpiderCluster}
          spiderPositions={spiderPositions}
          isLight={isLight}
        />

        <GeoTowerMarkersSection
          closeTowerOverlays={closeTowerOverlays}
          activeSpiderCluster={activeSpiderCluster}
          activeSheetCluster={activeSheetCluster}
          infraGrouping={infraGrouping}
          setContextMenu={setContextMenu}
          setSpiderfiedClusterId={setSpiderfiedClusterId}
          setTowerSheetClusterId={setTowerSheetClusterId}
          isLight={isLight}
          presentation={presentation}
          onSelect={onSelect}
          movingNode={movingNode}
          geoTool={geoTool}
        />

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

        <GeoPtpDraftSection
          ptpHoverPos={ptpHoverPos}
          geoTool={geoTool}
          ptpDraftAp={ptpDraftAp}
          ptpDraftStation={ptpDraftStation}
        />

        <GeoLoadBalancersSection
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          geoLbs={geoLbs}
          selectedNodeKey={selectedNodeKey}
          activeMarkerDrag={activeMarkerDrag}
          spiderPositions={spiderPositions}
          setTowerSheetClusterId={setTowerSheetClusterId}
          clearLive={clearLive}
          isInfraVisibleIndividually={isInfraVisibleIndividually}
          movingNodeKey={movingNodeKey}
          setActiveMarkerDrag={setActiveMarkerDrag}
          setLiveDrag={setLiveDrag}
          spiderfiedKeys={spiderfiedKeys}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          onMoveLocation={onMoveLocation}
          movingNode={movingNode}
          onCancelMoving={onCancelMoving}
          geoTool={geoTool}
          isAdmin={isAdmin}
        />

        <GeoRoutersSection
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          geoRouters={geoRouters}
          selectedNodeKey={selectedNodeKey}
          activeMarkerDrag={activeMarkerDrag}
          spiderPositions={spiderPositions}
          setTowerSheetClusterId={setTowerSheetClusterId}
          clearLive={clearLive}
          isInfraVisibleIndividually={isInfraVisibleIndividually}
          movingNodeKey={movingNodeKey}
          setActiveMarkerDrag={setActiveMarkerDrag}
          setLiveDrag={setLiveDrag}
          spiderfiedKeys={spiderfiedKeys}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          onMoveLocation={onMoveLocation}
          movingNode={movingNode}
          onCancelMoving={onCancelMoving}
          geoTool={geoTool}
          isAdmin={isAdmin}
        />

        <GeoAccessPointsSection
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          geoAps={geoAps}
          selectedNodeKey={selectedNodeKey}
          activeMarkerDrag={activeMarkerDrag}
          spiderPositions={spiderPositions}
          setTowerSheetClusterId={setTowerSheetClusterId}
          clearLive={clearLive}
          isInfraVisibleIndividually={isInfraVisibleIndividually}
          movingNodeKey={movingNodeKey}
          setActiveMarkerDrag={setActiveMarkerDrag}
          setLiveDrag={setLiveDrag}
          spiderfiedKeys={spiderfiedKeys}
          rotationOf={rotationOf}
          selectedPtpNodeKeys={selectedPtpNodeKeys}
          filtered={filtered}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          onMoveLocation={onMoveLocation}
          movingNode={movingNode}
          onCancelMoving={onCancelMoving}
          geoTool={geoTool}
        />

        <GeoClientsSection
          closeTowerOverlays={closeTowerOverlays}
          coordByKey={coordByKey}
          geoClients={geoClients}
          selectedNodeKey={selectedNodeKey}
          clearLive={clearLive}
          movingNodeKey={movingNodeKey}
          setLiveDrag={setLiveDrag}
          clusterRef={clusterRef}
          editing={editing}
          presentation={presentation}
          onSelect={onSelect}
          onMoveLocation={onMoveLocation}
          movingNode={movingNode}
          onCancelMoving={onCancelMoving}
          geoTool={geoTool}
        />
      </MapContainer>

      {/* Lista rápida flotante de equipos de la torre (sincronizada con el abanico sobre el mapa) */}
      {activeSheetCluster && !presentation && (
        <GeoTowerSheet
          cluster={activeSheetCluster}
          isAdmin={isAdmin}
          onSelectDevice={(type, id) => {
            setTowerSheetClusterId(null)
            onSelect({ kind: 'node', nodeType: type, id })
          }}
          onStartMoveNode={(type, id, name) => {
            closeTowerOverlays()
            onStartMoveNode(type, id, name)
          }}
          onClose={closeTowerOverlays}
        />
      )}

      <GeoMapControls
        mapTheme={mapTheme}
        onMapThemeChange={onMapThemeChange}
        isLight={isLight}
        presentation={presentation}
        movingNode={movingNode}
        showRfLegend={filters.showSectors && geoAps.length > 0}
        invertRfPalette={filters.sectorInvertPalette}
        onToggleInvertRfPalette={onToggleInvertSectorPalette}
        onCancelMoving={onCancelMoving}
        onZoomIn={() => mapRef.current?.zoomIn()}
        onZoomOut={() => mapRef.current?.zoomOut()}
        panLocked={panLocked}
        onTogglePanLock={() => setPanLocked((v) => !v)}
        onFocusAll={() => {
          if (mapRef.current) {
            fitMapToPoints(mapRef.current, fitPoints, fallbackFitPoint, true)
          }
        }}
      />
    </div>
  )
}
