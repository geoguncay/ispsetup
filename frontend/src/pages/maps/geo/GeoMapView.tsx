/**
 * GeoMapView — Mapa geográfico NOC rediseñado a pantalla completa.
 * Incluye 4 mapas base, conos sectoriales, balanceadores/routers/APs/PtP/clientes,
 * perfiles de enlace, edición interactiva y sincronización con vista dividida.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polyline,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from 'react-leaflet'
import { ArrowLeftRight, MousePointer2, Radio } from 'lucide-react'
import { MarkerCluster } from '../MarkerCluster'
import { DEFAULT_CENTER } from '../mapTypes'
import { bearingDeg } from '../radio/geo'
import { MAP_TILE_CONFIG } from './mapTiles'
import { SectorCoverageLayer } from './SectorCoverageLayer'
import { nocApIcon, nocClientIcon, nocLoadBalancerIcon, nocRouterIcon } from './nocIcons'
import {
  formatDistance,
  haversineMeters,
  LINK_KIND_COLOR,
  makeNodeKey,
  signalColor,
  statusHex,
  type MapFiltersState,
  type MapStyle,
  type NodeType,
  type SelectionTarget,
  type SnapshotAccessPoint,
} from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

export type GeoTool = 'select' | 'add-ap' | 'add-ptp'

export interface MovingNodeTarget {
  type: NodeType
  id: string
  name: string
}

interface Props {
  filtered: FilteredTopology
  filters: MapFiltersState
  mapStyle: MapStyle
  editing: boolean
  presentation: boolean
  selection: SelectionTarget
  onSelect: (target: SelectionTarget) => void
  onMoveLocation: (type: NodeType, id: string, lat: number, lng: number, onSettled?: () => void) => void
  movingNode: MovingNodeTarget | null
  onCancelMoving: () => void
  geoTool: GeoTool
  onGeoToolChange: (tool: GeoTool) => void
  ptpDraftAp: { lat: number; lng: number } | null
  ptpDraftStation: { lat: number; lng: number } | null
  onMapClick: (lat: number, lng: number) => void
  focusTarget: { key: string; nonce: number } | null
  filterFitKey: string
  fallbackFitPoint?: [number, number] | null
  mapContainerRef?: React.RefObject<HTMLDivElement | null>
  isAdmin: boolean
}

function MapAutoResize({ containerRef }: { containerRef: React.RefObject<HTMLDivElement | null> }) {
  const map = useMap()
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [map, containerRef])
  return null
}

function MapAutoFit({
  points,
  filterKey,
  fallbackPoint,
}: {
  points: [number, number][]
  filterKey: string
  fallbackPoint?: [number, number] | null
}) {
  const map = useMap()
  const lastFittedKey = useRef<string | null>(null)
  const didInitial = useRef(false)

  useEffect(() => {
    const targetPoints = points.length > 0 ? points : fallbackPoint ? [fallbackPoint] : []
    if (targetPoints.length === 0) return

    const filterChanged = lastFittedKey.current !== null && lastFittedKey.current !== filterKey
    if (!didInitial.current || filterChanged) {
      didInitial.current = true
      lastFittedKey.current = filterKey

      if (targetPoints.length === 1) {
        if (filterChanged) {
          map.flyTo(targetPoints[0], 15, { duration: 0.7 })
        } else {
          map.setView(targetPoints[0], 15)
        }
      } else {
        const bounds = L.latLngBounds(targetPoints)
        if (filterChanged) {
          map.flyToBounds(bounds, { padding: [70, 70], maxZoom: 16, duration: 0.7 })
        } else {
          map.fitBounds(bounds, { padding: [60, 60], maxZoom: 16 })
        }
      }
    }
  }, [map, points, filterKey, fallbackPoint])

  return null
}

function MapClickBridge({ enabled, onClick }: { enabled: boolean; onClick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      if (enabled) onClick(e.latlng.lat, e.latlng.lng)
    },
  })
  return null
}

function MapFocusFly({
  focusTarget,
  coordByKey,
}: {
  focusTarget: { key: string; nonce: number } | null
  coordByKey: Map<string, [number, number]>
}) {
  const map = useMap()
  const [pulsePos, setPulsePos] = useState<[number, number] | null>(null)

  useEffect(() => {
    if (!focusTarget) return
    const pos = coordByKey.get(focusTarget.key)
    if (!pos) return
    map.flyTo(pos, Math.max(map.getZoom(), 15), { duration: 0.65 })
    setPulsePos(pos)
    const timer = setTimeout(() => setPulsePos(null), 2600)
    return () => clearTimeout(timer)
  }, [focusTarget, coordByKey, map])

  if (!pulsePos) return null
  return (
    <CircleMarker
      center={pulsePos}
      radius={22}
      pathOptions={{
        color: '#38bdf8',
        weight: 2.5,
        fillColor: '#38bdf8',
        fillOpacity: 0.14,
        className: 'map-focus-ring',
      }}
      interactive={false}
    />
  )
}

export function GeoMapView({
  filtered,
  filters,
  mapStyle,
  editing,
  presentation,
  selection,
  onSelect,
  onMoveLocation,
  movingNode,
  onCancelMoving,
  geoTool,
  onGeoToolChange,
  ptpDraftAp,
  ptpDraftStation,
  onMapClick,
  focusTarget,
  filterFitKey,
  fallbackFitPoint = null,
  mapContainerRef,
  isAdmin,
}: Props) {
  const internalRef = useRef<HTMLDivElement>(null)
  const containerRef = mapContainerRef ?? internalRef
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null)
  const [liveDrag, setLiveDrag] = useState<Record<string, [number, number]>>({})

  const tile = MAP_TILE_CONFIG[mapStyle]
  const selectedNodeKey = selection?.kind === 'node' ? makeNodeKey(selection.nodeType, selection.id) : null
  const movingNodeKey = movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null
  const selectedLinkId = selection?.kind === 'link' ? selection.id : null

  // Aplicar posición viva mientras se arrastra un marcador
  const posOf = (key: string, lat: number | null, lng: number | null): [number, number] | null => {
    if (liveDrag[key]) return liveDrag[key]
    if (lat == null || lng == null) return null
    return [lat, lng]
  }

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
    return ap.rotation_deg ?? 0
  }

  const clearLive = (key: string) =>
    setLiveDrag((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })

  const statusByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const lb of geoLbs) map.set(makeNodeKey('load_balancer', lb.id), lb.status)
    for (const r of geoRouters) map.set(makeNodeKey('router', r.id), r.status)
    for (const a of geoAps) map.set(makeNodeKey('ap', a.id), a.status)
    return map
  }, [geoLbs, geoRouters, geoAps])

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full bg-[#060911] ${tile.darkTileFilter ? 'noc-dark-tiles' : ''} ${
        movingNode ? 'cursor-crosshair' : ''
      }`}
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

        <MapAutoResize containerRef={containerRef} />
        <MapAutoFit points={fitPoints} filterKey={filterFitKey} fallbackPoint={fallbackFitPoint} />
        <MapClickBridge
          enabled={!presentation && (editing || geoTool !== 'select' || Boolean(movingNode))}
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

        {/* Cobertura RF sectorial estilo UISP (Weak → Strong + contorno punteado nítido) */}
        {filters.showSectors &&
          geoAps
            .filter((ap) => !filtered.ptpApIds.has(ap.id))
            .map((ap) => {
              const key = makeNodeKey('ap', ap.id)
              const pos = coordByKey.get(key)
              if (!pos) return null
              return (
                <SectorCoverageLayer
                  key={`sector:${ap.id}`}
                  ap={ap}
                  lat={pos[0]}
                  lng={pos[1]}
                  mapStyle={mapStyle}
                  selected={selectedNodeKey === key}
                  onSelect={() => {
                    if (!presentation && geoTool === 'select' && !movingNode) {
                      onSelect({ kind: 'node', nodeType: 'ap', id: ap.id })
                    }
                  }}
                />
              )
            })}

        {/* Enlaces geográficos */}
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
          const casingColor = isSelected ? '#ffffff' : mapStyle === 'dark' ? '#020617' : '#ffffff'
          const distStr = formatDistance(haversineMeters(posA, posB))
          const tooltipText = l.label || (l.kind === 'ptp' ? `${distStr}${apA?.frequency_mhz ? ` · ${apA.frequency_mhz} MHz` : ''}` : distStr)

          return (
            <Fragment key={l.id}>
              {/* Halo de contraste para que las líneas se distingan perfectamente sobre el cono de cobertura */}
              <Polyline
                positions={[posA, posB]}
                pane="rf-links-pane"
                pathOptions={{
                  color: casingColor,
                  weight: weight + 2.6,
                  opacity: isSelected ? 0.95 : 0.85,
                  dashArray: l.derived ? '6 5' : undefined,
                  lineCap: 'round',
                }}
                interactive={false}
              />
              <Polyline
                positions={[posA, posB]}
                pane="rf-links-pane"
                pathOptions={{
                  color,
                  weight,
                  opacity: 0.98,
                  dashArray: l.derived ? '6 5' : undefined,
                  lineCap: 'round',
                }}
                interactive={false}
              />
              {!presentation && geoTool === 'select' && !movingNode && (
                <Polyline
                  positions={[posA, posB]}
                  pane="rf-links-pane"
                  pathOptions={{ color: '#000', weight: editing ? 8 : 16, opacity: 0 }}
                  eventHandlers={{
                    click: (e) => {
                      L.DomEvent.stopPropagation(e)
                      onSelect({ kind: 'link', id: l.id })
                    },
                  }}
                >
                  {filters.showLabels && (
                    <Tooltip sticky direction="top" className="noc-map-tooltip">
                      {tooltipText}
                    </Tooltip>
                  )}
                </Polyline>
              )}
            </Fragment>
          )
        })}

        {/* Puntos temporales al trazar un nuevo enlace PtP */}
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

        {/* Balanceadores */}
        {geoLbs.map((lb) => {
          const key = makeNodeKey('load_balancer', lb.id)
          const pos = coordByKey.get(key)
          if (!pos) return null
          const canDrag = !presentation && isAdmin && ((editing && geoTool === 'select') || movingNodeKey === key)
          return (
            <Marker
              key={key}
              position={pos}
              icon={nocLoadBalancerIcon(lb.status, selectedNodeKey === key || movingNodeKey === key)}
              draggable={canDrag}
              zIndexOffset={movingNodeKey === key ? 900 : 300}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    onSelect({ kind: 'node', nodeType: 'load_balancer', id: lb.id })
                  }
                },
                drag: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                },
                dragend: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                  onMoveLocation('load_balancer', lb.id, ll.lat, ll.lng, () => clearLive(key))
                  if (movingNodeKey === key) onCancelMoving()
                },
              }}
            >
              {filters.showLabels && (
                <Tooltip direction="top" offset={[0, -22]} className="noc-map-tooltip">
                  {lb.name}
                </Tooltip>
              )}
            </Marker>
          )
        })}

        {/* Routers */}
        {geoRouters.map((r) => {
          const key = makeNodeKey('router', r.id)
          const pos = coordByKey.get(key)
          if (!pos) return null
          const canDrag = !presentation && isAdmin && ((editing && geoTool === 'select') || movingNodeKey === key)
          return (
            <Marker
              key={key}
              position={pos}
              icon={nocRouterIcon(r.status, selectedNodeKey === key || movingNodeKey === key)}
              draggable={canDrag}
              zIndexOffset={movingNodeKey === key ? 900 : 250}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    onSelect({ kind: 'node', nodeType: 'router', id: r.id })
                  }
                },
                drag: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                },
                dragend: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                  onMoveLocation('router', r.id, ll.lat, ll.lng, () => clearLive(key))
                  if (movingNodeKey === key) onCancelMoving()
                },
              }}
            >
              {filters.showLabels && (
                <Tooltip direction="top" offset={[0, -22]} className="noc-map-tooltip">
                  {r.name}
                </Tooltip>
              )}
            </Marker>
          )
        })}

        {/* APs y Estaciones PtP */}
        {geoAps.map((ap) => {
          const key = makeNodeKey('ap', ap.id)
          const pos = coordByKey.get(key)
          if (!pos) return null
          const canDrag = !presentation && ((editing && geoTool === 'select') || movingNodeKey === key)
          return (
            <Marker
              key={key}
              position={pos}
              icon={nocApIcon(ap.role, ap.status, rotationOf(ap), selectedNodeKey === key || movingNodeKey === key)}
              draggable={canDrag}
              zIndexOffset={movingNodeKey === key ? 900 : 200}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stopPropagation(e)
                  if (!presentation && geoTool === 'select' && !movingNode) {
                    onSelect({ kind: 'node', nodeType: 'ap', id: ap.id })
                  }
                },
                drag: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                },
                dragend: (e) => {
                  const ll = e.target.getLatLng()
                  setLiveDrag((p) => ({ ...p, [key]: [ll.lat, ll.lng] }))
                  onMoveLocation('ap', ap.id, ll.lat, ll.lng, () => clearLive(key))
                  if (movingNodeKey === key) onCancelMoving()
                },
              }}
            >
              {filters.showLabels && (
                <Tooltip direction="top" offset={[0, -20]} className="noc-map-tooltip">
                  {ap.name}
                  {ap.signal_dbm != null ? ` · ${ap.signal_dbm.toFixed(0)} dBm` : ''}
                </Tooltip>
              )}
            </Marker>
          )
        })}

        {/* Clientes: fuera del cluster cuando están en modo edición o siendo movidos/seleccionados para arrastrar sin fricción */}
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

      {/* Banner de reubicación rápida de un nodo seleccionado */}
      {movingNode && !presentation && (
        <div className="absolute bottom-4 left-1/2 z-[560] -translate-x-1/2 flex items-center gap-3 rounded-full border border-sky-400/60 bg-slate-950/95 px-4 py-2 text-xs font-medium text-sky-100 shadow-2xl backdrop-blur-md">
          <span>
            Reubicando <strong>{movingNode.name}</strong>: arrastra el pin o haz clic en el nuevo punto del mapa.
          </span>
          <button
            type="button"
            onClick={onCancelMoving}
            className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
          >
            Cancelar (Esc)
          </button>
        </div>
      )}

      {/* Herramientas flotantes de edición sobre el mapa */}
      {editing && !presentation && (
        <div className="absolute bottom-3 left-1/2 z-[500] -translate-x-1/2 flex items-center gap-1 rounded-xl border border-amber-500/40 bg-card/95 p-1 shadow-2xl backdrop-blur-md">
          <button
            type="button"
            onClick={() => onGeoToolChange('select')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              geoTool === 'select'
                ? 'bg-amber-500/25 text-amber-200'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <MousePointer2 className="h-3.5 w-3.5" /> Mover / Seleccionar
          </button>
          <button
            type="button"
            onClick={() => onGeoToolChange('add-ap')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              geoTool === 'add-ap'
                ? 'bg-orange-500/25 text-orange-200'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Radio className="h-3.5 w-3.5" /> + AP Sector
          </button>
          <button
            type="button"
            onClick={() => onGeoToolChange('add-ptp')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              geoTool === 'add-ptp'
                ? 'bg-teal-500/25 text-teal-200'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ArrowLeftRight className="h-3.5 w-3.5" /> + Enlace PtP
          </button>
        </div>
      )}

      {/* Leyenda Weak → Strong estilo UISP (arriba-derecha) */}
      {filters.showSectors && geoAps.some((ap) => !filtered.ptpApIds.has(ap.id)) && (
        <div className="pointer-events-none absolute top-[68px] right-3 z-[460] flex items-center gap-2 rounded-lg border border-border/70 bg-card/90 px-3 py-1.5 text-[10px] font-medium text-foreground shadow-lg backdrop-blur-md">
          <span className="text-muted-foreground">Weak</span>
          <div
            className="h-1.5 w-24 rounded-full"
            style={{
              background:
                'linear-gradient(90deg, #22d3ee 0%, #22c55e 28%, #ca8a04 56%, #c2410c 80%, #991b1b 100%)',
            }}
          />
          <span className="text-muted-foreground">Strong</span>
        </div>
      )}

      {/* Leyenda discreta inferior-izquierda */}
      {!presentation && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-[450] hidden lg:flex items-center gap-3 rounded-lg border border-border/60 bg-card/85 px-3 py-1.5 text-[10px] text-muted-foreground backdrop-blur-md">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: statusHex('online') }} /> Online
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: statusHex('degraded') }} /> Degradado
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: statusHex('offline') }} /> Offline
          </span>
          <span className="h-3 w-px bg-border/60" />
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-3 bg-orange-400" /> PtP
          </span>
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-3 bg-violet-400" /> Uplink
          </span>
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-3 bg-cyan-400" /> Fibra
          </span>
        </div>
      )}
    </div>
  )
}
