/**
 * NetworkMapWorkspace — Workspace unificado NOC de Mapa Geográfico + Lienzo de Topología + Presentaciones.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { ApFormModal, PtpFormModal, type ApFormValues, type PtpFormValues } from './radio/RadioNodeModals'
import { useMapSnapshot } from './hooks/useMapSnapshot'
import { useMapViews, type MapViewPayload } from './hooks/useMapViews'
import { useCanvasTheme } from './hooks/useCanvasTheme'
import { filterSnapshot } from './utils/filterSnapshot'
import { TopCommandBar } from './components/TopCommandBar'
import { FiltersPanel } from './components/FiltersPanel'
import { InspectorPanel } from './components/InspectorPanel'
import { ViewsModal } from './components/ViewsModal'
import { ExportModal } from './components/ExportModal'
import { PresentationHud } from './components/PresentationHud'
import { RfLinkProfileDock, type RfEndpoint } from './components/RfLinkProfileDock'
import { TopologyCanvas } from './canvas/TopologyCanvas'
import { GeoMapView, type GeoTool, type MovingNodeTarget } from './geo/GeoMapView'
import {
  DEFAULT_FILTERS,
  makeNodeKey,
  type LinkKind,
  type MapFiltersState,
  type MapStyle,
  type MapViewItem,
  type MediumFilter,
  type NodeRef,
  type NodeType,
  type SelectionTarget,
  type SnapshotAccessPoint,
  type SnapshotLink,
  type ViewMode,
} from './types'

interface Props {
  initialMedium?: MediumFilter
  initialMode?: ViewMode
}

function mergeFilters(base: MapFiltersState, incoming?: Partial<MapFiltersState> | null): MapFiltersState {
  if (!incoming) return base
  return {
    ...base,
    ...incoming,
    layers: {
      ...base.layers,
      ...(incoming.layers ?? {}),
    },
  }
}

export function NetworkMapWorkspace({ initialMedium = 'all', initialMode }: Props) {
  const [searchParams] = useSearchParams()
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'admin'

  const paramMode = searchParams.get('mode') as ViewMode | null
  const validParamMode = paramMode && ['map', 'topology', 'split'].includes(paramMode) ? paramMode : null
  const defaultMode: ViewMode = validParamMode ?? initialMode ?? (initialMedium === 'all' ? 'split' : 'map')

  const [viewMode, setViewMode] = useState<ViewMode>(defaultMode)
  const [mapStyle, setMapStyle] = useState<MapStyle>('streets')
  const { canvasTheme, setCanvasTheme, isLight: canvasIsLight } = useCanvasTheme()
  const [rfDockDismissedKey, setRfDockDismissedKey] = useState<string | null>(null)
  const [rfDockForcedKey, setRfDockForcedKey] = useState<string | null>(null)
  const [filters, setFilters] = useState<MapFiltersState>(() => ({
    ...DEFAULT_FILTERS,
    medium: initialMedium,
  }))
  const [activeView, setActiveView] = useState<MapViewItem | null>(null)
  const [includedNodes, setIncludedNodes] = useState<string[] | null>(null)
  const [savedPositions, setSavedPositions] = useState<Record<string, { x: number; y: number }>>({})
  const [hasUnsavedLayout, setHasUnsavedLayout] = useState(false)

  const [filtersOpen, setFiltersOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [presentation, setPresentation] = useState(false)
  const [viewsModalOpen, setViewsModalOpen] = useState(false)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [selection, setSelection] = useState<SelectionTarget>(null)
  const [focusTarget, setFocusTarget] = useState<{ key: string; nonce: number } | null>(null)
  const [layoutNonce, setLayoutNonce] = useState(0)
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // Estado de edición geográfica (AP / PtP / mover nodo)
  const [geoTool, setGeoTool] = useState<GeoTool>('select')
  const [movingNode, setMovingNode] = useState<MovingNodeTarget | null>(null)
  const [draftApPos, setDraftApPos] = useState<{ lat: number; lng: number } | null>(null)
  const [draftStationPos, setDraftStationPos] = useState<{ lat: number; lng: number } | null>(null)
  const [editingAp, setEditingAp] = useState<SnapshotAccessPoint | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  const workspaceRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const appliedInitialView = useRef(false)

  const { data: company } = useQuery<{ name: string }>({
    queryKey: ['company'],
    queryFn: async () => (await api.get('/company')).data,
    staleTime: 5 * 60 * 1000,
  })

  const snap = useMapSnapshot(editing)
  const viewsApi = useMapViews()

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(t)
  }, [toast])

  // Sincronizar cambios de ruta (/maps vs /maps/radio vs /maps/fiber)
  useEffect(() => {
    setFilters((prev) => ({ ...prev, medium: initialMedium }))
    if (initialMedium !== 'all') {
      setViewMode(validParamMode ?? 'map')
      setActiveView(null)
      setIncludedNodes(null)
    }
  }, [initialMedium, validParamMode])

  const applyView = useCallback((view: MapViewItem | null) => {
    setActiveView(view)
    setHasUnsavedLayout(false)
    if (!view) {
      setIncludedNodes(null)
      setSavedPositions({})
      return
    }
    setViewMode(view.view_mode)
    setMapStyle(view.map_style)
    setFilters(mergeFilters(DEFAULT_FILTERS, view.filters))
    setSavedPositions(view.node_positions ?? {})
    setIncludedNodes(view.included_nodes ?? null)
  }, [])

  // Cargar vista predeterminada o ?view=<id> al iniciar /maps
  useEffect(() => {
    if (appliedInitialView.current || viewsApi.isLoading || initialMedium !== 'all') return
    appliedInitialView.current = true
    const requestedId = searchParams.get('view')
    const found = requestedId
      ? viewsApi.views.find((v) => v.id === requestedId)
      : viewsApi.views.find((v) => v.is_default)
    if (found) applyView(found)
  }, [viewsApi.views, viewsApi.isLoading, initialMedium, searchParams, applyView])

  // Cancelar reubicación rápida con tecla Escape
  useEffect(() => {
    if (!movingNode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMovingNode(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [movingNode])

  // Salir de presentación con Escape o al salir de Fullscreen del navegador
  useEffect(() => {
    if (!presentation) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresentation(false)
    }
    const onFsChange = () => {
      if (!document.fullscreenElement) setPresentation(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFsChange)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('fullscreenchange', onFsChange)
    }
  }, [presentation])

  const enterPresentation = useCallback(() => {
    setEditing(false)
    setFiltersOpen(false)
    setSelection(null)
    setPresentation(true)
    workspaceRef.current?.requestFullscreen?.().catch(() => {})
  }, [])

  const exitPresentation = useCallback(() => {
    setPresentation(false)
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {})
    }
  }, [])

  const filtered = useMemo(
    () => filterSnapshot(snap.snapshot, filters, includedNodes),
    [snap.snapshot, filters, includedNodes],
  )

  const counts = useMemo(() => {
    const raw = snap.snapshot
    if (!raw) return { load_balancers: 0, routers: 0, aps: 0, ptp: 0, clients: 0, links: 0 }
    let ptp = 0
    let aps = 0
    for (const a of raw.access_points) {
      if (filtered.ptpApIds.has(a.id)) ptp += 1
      else aps += 1
    }
    return {
      load_balancers: raw.load_balancers.length,
      routers: raw.routers.length,
      aps,
      ptp,
      clients: raw.clients.length,
      links: raw.links.length,
    }
  }, [snap.snapshot, filtered.ptpApIds])

  const activeLayerCount = useMemo(() => {
    const hiddenLayers = Object.values(filters.layers).filter((v) => !v).length
    return hiddenLayers + (includedNodes && includedNodes.length > 0 ? 1 : 0)
  }, [filters.layers, includedNodes])

  const handleFocusNode = useCallback((nodeType: NodeType, id: string) => {
    setSelection({ kind: 'node', nodeType, id })
    setFocusTarget({ key: makeNodeKey(nodeType, id), nonce: Date.now() })
  }, [])

  const handlePositionsChange = useCallback((next: Record<string, { x: number; y: number }>) => {
    setSavedPositions(next)
    setHasUnsavedLayout(true)
  }, [])

  const handleAutoLayout = useCallback(() => {
    setSavedPositions({})
    setLayoutNonce((n) => n + 1)
    setHasUnsavedLayout(true)
  }, [])

  const handleQuickSaveView = async () => {
    if (!activeView) {
      setViewsModalOpen(true)
      return
    }
    try {
      const updated = await viewsApi.updateView.mutateAsync({
        id: activeView.id,
        view_mode: viewMode,
        map_style: mapStyle,
        filters,
        node_positions: Object.keys(savedPositions).length > 0 ? savedPositions : null,
      })
      setActiveView(updated)
      setHasUnsavedLayout(false)
      showToast('ok', `Vista "${updated.name}" actualizada`)
    } catch (err: any) {
      showToast('err', err?.response?.data?.detail ?? 'No se pudo guardar la vista')
    }
  }

  // Mutaciones de enlaces y nodos
  const handleCreateLink = useCallback(
    (source: NodeRef, target: NodeRef, kind: LinkKind) => {
      snap.createLink.mutate(
        {
          kind,
          source_type: source.type,
          source_id: source.id,
          target_type: target.type,
          target_id: target.id,
        },
        {
          onSuccess: (created) => {
            setSelection({ kind: 'link', id: created.id })
            showToast('ok', 'Conexión creada')
          },
          onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo crear el enlace'),
        },
      )
    },
    [snap.createLink, showToast],
  )

  const handleUpdateLink = useCallback(
    (id: string, patch: { kind?: LinkKind; label?: string | null }) => {
      snap.updateLink.mutate(
        { id, ...patch },
        {
          onSuccess: () => showToast('ok', 'Enlace actualizado'),
          onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo actualizar el enlace'),
        },
      )
    },
    [snap.updateLink, showToast],
  )

  const handleDeleteLink = useCallback(
    (id: string) => {
      snap.deleteLink.mutate(id, {
        onSuccess: () => {
          setSelection((cur) => (cur?.kind === 'link' && cur.id === id ? null : cur))
          showToast('ok', 'Enlace eliminado')
        },
        onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo eliminar el enlace'),
      })
    },
    [snap.deleteLink, showToast],
  )

  const handleMaterializeLink = useCallback(
    (link: SnapshotLink) => {
      handleCreateLink(
        { type: link.source_type, id: link.source_id },
        { type: link.target_type, id: link.target_id },
        link.kind,
      )
    },
    [handleCreateLink],
  )

  const handleMoveLocation = useCallback(
    (type: NodeType, id: string, latitude: number, longitude: number, onSettled?: () => void) => {
      snap.moveLocation.mutate(
        { type, id, latitude, longitude },
        {
          onSuccess: () => showToast('ok', 'Ubicación actualizada'),
          onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo mover la ubicación'),
          onSettled,
        },
      )
    },
    [snap.moveLocation, showToast],
  )

  const handleUpdateApCoverage = useCallback(
    (id: string, patch: { rotation_deg: number; beamwidth_deg: number; coverage_radius_m: number }) => {
      snap.updateAp.mutate(
        { id, ...patch },
        {
          onSuccess: () => showToast('ok', 'Cobertura sectorial actualizada'),
          onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo actualizar el AP'),
        },
      )
    },
    [snap.updateAp, showToast],
  )

  const handleDeleteAp = useCallback(
    (ap: SnapshotAccessPoint) => {
      if (!window.confirm(`¿Eliminar el equipo "${ap.name}" y sus enlaces?`)) return
      snap.deleteAp.mutate(ap.id, {
        onSuccess: () => {
          setSelection(null)
          setEditingAp(null)
          showToast('ok', 'AP eliminado')
        },
        onError: (err: any) => showToast('err', err?.response?.data?.detail ?? 'No se pudo eliminar el AP'),
      })
    },
    [snap.deleteAp, showToast],
  )

  // Flujo de creación de AP / PtP sobre el mapa geográfico
  const cancelDrafts = () => {
    setDraftApPos(null)
    setDraftStationPos(null)
    setModalError(null)
  }

  const handleGeoMapClick = (lat: number, lng: number) => {
    if (geoTool === 'add-ap') {
      setDraftApPos({ lat, lng })
    } else if (geoTool === 'add-ptp') {
      if (!draftApPos) setDraftApPos({ lat, lng })
      else if (!draftStationPos) setDraftStationPos({ lat, lng })
    }
  }

  const handleSaveNewAp = (v: ApFormValues) => {
    if (!draftApPos) return
    snap.createAp.mutate(
      {
        name: v.name,
        latitude: draftApPos.lat,
        longitude: draftApPos.lng,
        ip: v.ip,
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        rotation_deg: v.rotation_deg,
        connect_to: v.connect_to,
      },
      {
        onSuccess: () => {
          cancelDrafts()
          setGeoTool('select')
          showToast('ok', `AP "${v.name}" creado`)
        },
        onError: (err: any) => setModalError(err?.response?.data?.detail ?? 'No se pudo crear el AP'),
      },
    )
  }

  const handleSaveNewPtp = (v: PtpFormValues) => {
    if (!draftApPos || !draftStationPos) return
    snap.createPtp.mutate(
      {
        ap: { ...v.ap, latitude: draftApPos.lat, longitude: draftApPos.lng },
        station: { ...v.station, latitude: draftStationPos.lat, longitude: draftStationPos.lng },
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        connect_to: v.connect_to,
      },
      {
        onSuccess: () => {
          cancelDrafts()
          setGeoTool('select')
          showToast('ok', `Enlace PtP "${v.ap.name} ↔ ${v.station.name}" creado`)
        },
        onError: (err: any) => setModalError(err?.response?.data?.detail ?? 'No se pudo crear el enlace PtP'),
      },
    )
  }

  const handleSaveEditAp = (v: ApFormValues) => {
    if (!editingAp) return
    snap.updateAp.mutate(
      {
        id: editingAp.id,
        name: v.name,
        ip: v.ip,
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        rotation_deg: v.rotation_deg,
      },
      {
        onSuccess: () => {
          setEditingAp(null)
          setModalError(null)
          showToast('ok', `AP "${v.name}" actualizado`)
        },
        onError: (err: any) => setModalError(err?.response?.data?.detail ?? 'No se pudo actualizar el AP'),
      },
    )
  }

  // Datos adaptados para ApFormModal / PtpFormModal existentes
  const modalRouters = useMemo(
    () => (snap.snapshot?.routers ?? []).map((r) => ({ id: r.id, name: r.name, latitude: r.latitude, longitude: r.longitude })),
    [snap.snapshot?.routers],
  )
  const modalAps = useMemo(
    () =>
      (snap.snapshot?.access_points ?? [])
        .filter((a) => a.latitude != null && a.longitude != null)
        .map((a) => ({
          id: a.id,
          name: a.name,
          latitude: a.latitude!,
          longitude: a.longitude!,
          role: a.role,
          link_mode: a.link_mode,
          ip: a.ip,
          frequency_mhz: a.frequency_mhz,
          channel_width_mhz: a.channel_width_mhz,
          rotation_deg: a.rotation_deg,
        })),
    [snap.snapshot?.access_points],
  )

  const statsSummary = `${filtered.loadBalancers.length} LB · ${filtered.routers.length} Routers · ${filtered.accessPoints.length} APs/PtP · ${filtered.clients.length} Clientes`
  const companyName = company?.name || 'ISP SETUP'
  const filterFitKey = `${filters.siteId}|${filters.routerId}|${filters.medium}|${activeView?.id ?? ''}`
  const selectedSiteCoord = useMemo<[number, number] | null>(() => {
    if (!filters.siteId || !snap.snapshot) return null
    const s = snap.snapshot.sites.find((x) => x.id === filters.siteId)
    return s && s.latitude != null && s.longitude != null ? [s.latitude, s.longitude] : null
  }, [filters.siteId, snap.snapshot])

  // Resolver extremos para el Panel Unificado de Perfil RF / Zona de Fresnel según la selección actual
  const rfProfileData = useMemo<{
    selectionKey: string
    autoOpen: boolean
    fromNode: boolean
    link: SnapshotLink | null
    source: RfEndpoint
    targets: RfEndpoint[]
  } | null>(() => {
    const raw = snap.snapshot
    if (!raw || !selection) return null

    const toEndpoint = (type: NodeType, id: string): RfEndpoint | null => {
      if (type === 'ap') {
        const a = raw.access_points.find((x) => x.id === id)
        if (!a || a.latitude == null || a.longitude == null) return null
        return {
          id: `ap:${a.id}`,
          nodeType: 'ap',
          nodeId: a.id,
          name: a.name,
          lat: a.latitude,
          lng: a.longitude,
          kindLabel: a.role === 'station' ? 'Station' : a.link_mode === 'ptp' ? 'AP PtP' : 'AP Sector',
          ip: a.ip,
          frequencyMhz: a.frequency_mhz,
          channelWidthMhz: a.channel_width_mhz,
          signalDbm: a.signal_dbm,
          noiseDbm: a.noise_dbm,
          ccq: a.ccq,
          rxBps: a.rx_bps,
          txBps: a.tx_bps,
        }
      }
      if (type === 'client') {
        const c = raw.clients.find((x) => x.id === id)
        if (!c || c.latitude == null || c.longitude == null) return null
        return {
          id: `client:${c.id}`,
          nodeType: 'client',
          nodeId: c.id,
          name: c.full_name,
          lat: c.latitude,
          lng: c.longitude,
          kindLabel: 'Estación / Cliente',
          ip: c.ip,
        }
      }
      if (type === 'router') {
        const r = raw.routers.find((x) => x.id === id)
        if (!r || r.latitude == null || r.longitude == null) return null
        return {
          id: `router:${r.id}`,
          nodeType: 'router',
          nodeId: r.id,
          name: r.name,
          lat: r.latitude,
          lng: r.longitude,
          kindLabel: 'Router',
          ip: r.lan_ip || r.ip,
        }
      }
      const lb = raw.load_balancers.find((x) => x.id === id)
      if (!lb || lb.latitude == null || lb.longitude == null) return null
      return {
        id: `load_balancer:${lb.id}`,
        nodeType: 'load_balancer',
        nodeId: lb.id,
        name: lb.name,
        lat: lb.latitude,
        lng: lb.longitude,
        kindLabel: 'Balanceador',
        ip: lb.lan_ip || lb.ip,
      }
    }

    if (selection.kind === 'link') {
      const link = raw.links.find((l) => l.id === selection.id)
      if (!link) return null
      const src = toEndpoint(link.source_type, link.source_id)
      const dst = toEndpoint(link.target_type, link.target_id)
      if (!src || !dst) return null
      return {
        selectionKey: `link:${link.id}`,
        autoOpen: true,
        fromNode: false,
        link,
        source: src,
        targets: [dst],
      }
    }

    if (selection.kind === 'node' && selection.nodeType === 'ap') {
      const src = toEndpoint('ap', selection.id)
      if (!src) return null
      const targets: RfEndpoint[] = []
      const seen = new Set<string>()
      for (const l of raw.links) {
        if (l.source_type === 'ap' && l.source_id === selection.id) {
          const ep = toEndpoint(l.target_type, l.target_id)
          if (ep && !seen.has(ep.id)) {
            seen.add(ep.id)
            targets.push(ep)
          }
        } else if (l.target_type === 'ap' && l.target_id === selection.id && l.kind === 'ptp') {
          const ep = toEndpoint(l.source_type, l.source_id)
          if (ep && !seen.has(ep.id)) {
            seen.add(ep.id)
            targets.push(ep)
          }
        }
      }
      for (const c of raw.clients) {
        if (c.access_point_id === selection.id) {
          const ep = toEndpoint('client', c.id)
          if (ep && !seen.has(ep.id)) {
            seen.add(ep.id)
            targets.push(ep)
          }
        }
      }
      if (targets.length === 0) return null
      return {
        selectionKey: `ap:${selection.id}`,
        autoOpen: false,
        fromNode: true,
        link: null,
        source: src,
        targets,
      }
    }

    return null
  }, [snap.snapshot, selection])

  const showRfDock = Boolean(
    rfProfileData &&
      !presentation &&
      !editing &&
      (viewMode === 'map' || viewMode === 'split') &&
      ((rfProfileData.autoOpen && rfDockDismissedKey !== rfProfileData.selectionKey) ||
        rfDockForcedKey === rfProfileData.selectionKey),
  )

  if (snap.isLoading) {
    return (
      <div className="flex h-full w-full items-center justify-center gap-3 bg-[#070b14] text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin text-brand-400" />
        <span className="text-sm">Cargando mapa y topología de red...</span>
      </div>
    )
  }

  if (snap.isError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#070b14] text-muted-foreground">
        <p className="text-sm">No se pudo cargar la topología de red.</p>
        <button type="button" onClick={() => snap.refetch()} className="btn-secondary text-xs">
          <RefreshCw className="h-3.5 w-3.5" /> Reintentar
        </button>
      </div>
    )
  }

  return (
    <div
      ref={workspaceRef}
      className={
        presentation
          ? 'fixed inset-0 z-[900] h-dvh w-screen overflow-hidden bg-[#070b14]'
          : 'relative h-full w-full overflow-hidden bg-[#070b14]'
      }
    >
      {/* Barra superior NOC o HUD de Presentación */}
      {presentation ? (
        <PresentationHud
          companyName={companyName}
          activeView={activeView}
          views={viewsApi.views}
          viewMode={viewMode}
          filtered={filtered}
          generatedAt={snap.snapshot?.generated_at}
          onSelectView={applyView}
          onViewModeChange={setViewMode}
          onExit={exitPresentation}
        />
      ) : (
        <TopCommandBar
          snapshot={snap.snapshot}
          filtered={filtered}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          views={viewsApi.views}
          activeView={activeView}
          hasUnsavedLayout={hasUnsavedLayout}
          onSelectView={applyView}
          onQuickSaveView={handleQuickSaveView}
          onOpenViewsModal={() => setViewsModalOpen(true)}
          onOpenExportModal={() => setExportModalOpen(true)}
          onEnterPresentation={enterPresentation}
          filters={filters}
          onFiltersChange={setFilters}
          hideMediumFilter={initialMedium !== 'all'}
          defaultMedium={initialMedium}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((v) => !v)}
          activeLayerCount={activeLayerCount}
          editing={editing}
          onToggleEditing={() => {
            setEditing((e) => {
              if (e) {
                setGeoTool('select')
                cancelDrafts()
              }
              return !e
            })
          }}
          fetching={snap.isFetching}
          onRefresh={() => snap.refetch()}
          onFocusNode={handleFocusNode}
        />
      )}

      {/* Panel flotante de filtros */}
      {!presentation && (
        <FiltersPanel
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          filters={filters}
          onChange={setFilters}
          mapStyle={mapStyle}
          onMapStyleChange={setMapStyle}
          canvasTheme={canvasTheme}
          onCanvasThemeChange={setCanvasTheme}
          viewMode={viewMode}
          counts={counts}
          onAutoLayout={handleAutoLayout}
          hasCustomPositions={Object.keys(savedPositions).length > 0}
        />
      )}

      {/* Escenario principal (capturado por ExportModal) */}
      <div
        ref={stageRef}
        className={`h-full w-full ${
          viewMode === 'split' ? 'grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-border/70' : ''
        }`}
      >
        {(viewMode === 'map' || viewMode === 'split') && (
          <div className="relative h-full w-full min-h-0 min-w-0">
            {viewMode === 'split' && !presentation && (
              <div className="pointer-events-none absolute bottom-3 right-3 z-[450] rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground backdrop-blur-sm">
                Mapa Geográfico
              </div>
            )}
            <GeoMapView
              filtered={filtered}
              filters={filters}
              mapStyle={mapStyle}
              editing={editing}
              presentation={presentation}
              selection={selection}
              onSelect={setSelection}
              onMoveLocation={handleMoveLocation}
              movingNode={movingNode}
              onCancelMoving={() => setMovingNode(null)}
              geoTool={geoTool}
              onGeoToolChange={(tool) => {
                setGeoTool(tool)
                cancelDrafts()
              }}
              ptpDraftAp={draftApPos}
              ptpDraftStation={draftStationPos}
              onMapClick={handleGeoMapClick}
              focusTarget={focusTarget}
              filterFitKey={filterFitKey}
              fallbackFitPoint={selectedSiteCoord}
              isAdmin={isAdmin}
            />
          </div>
        )}

        {(viewMode === 'topology' || viewMode === 'split') && (
          <div className="relative h-full w-full min-h-0 min-w-0">
            {viewMode === 'split' && !presentation && (
              <div className="pointer-events-none absolute top-[68px] left-3 z-20 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground backdrop-blur-sm">
                Lienzo de Topología
              </div>
            )}
            <TopologyCanvas
              filtered={filtered}
              filters={filters}
              canvasTheme={canvasTheme}
              isLight={canvasIsLight}
              onCanvasThemeChange={setCanvasTheme}
              editing={editing}
              presentation={presentation}
              selection={selection}
              onSelect={setSelection}
              savedPositions={savedPositions}
              onPositionsChange={handlePositionsChange}
              onCreateLink={handleCreateLink}
              onDeleteLink={handleDeleteLink}
              focusTarget={focusTarget}
              filterFitKey={filterFitKey}
              layoutNonce={layoutNonce}
              onRequestAutoLayout={handleAutoLayout}
            />
          </div>
        )}
      </div>

      {/* Inspector lateral derecho (se oculta cuando está abierta la ventana unificada RF para evitar superposición) */}
      {!presentation && !showRfDock && (
        <InspectorPanel
          selection={selection}
          snapshot={snap.snapshot}
          editing={editing}
          onClose={() => setSelection(null)}
          onFocusNode={handleFocusNode}
          onUpdateApCoverage={handleUpdateApCoverage}
          onEditAp={(ap) => setEditingAp(ap)}
          onDeleteAp={handleDeleteAp}
          onUpdateLink={handleUpdateLink}
          onDeleteLink={handleDeleteLink}
          onMaterializeLink={handleMaterializeLink}
          canOpenRfProfile={Boolean(rfProfileData)}
          movingNodeKey={movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null}
          isAdmin={isAdmin}
          onStartMoveNode={(type, id, name) => {
            setMovingNode((cur) =>
              cur && cur.type === type && cur.id === id ? null : { type, id, name },
            )
            if (viewMode === 'topology') setViewMode('split')
          }}
          onOpenRfProfile={() => {
            if (!rfProfileData) return
            setRfDockDismissedKey(null)
            setRfDockForcedKey(rfProfileData.selectionKey)
            if (viewMode === 'topology') setViewMode('split')
          }}
          saving={
            snap.updateAp.isPending ||
            snap.deleteAp.isPending ||
            snap.createLink.isPending ||
            snap.updateLink.isPending ||
            snap.deleteLink.isPending
          }
        />
      )}

      {/* Ventana unificada de Perfil RF, Elevación, Zona de Fresnel y propiedades del enlace */}
      {showRfDock && rfProfileData && (
        <RfLinkProfileDock
          source={rfProfileData.source}
          targets={rfProfileData.targets}
          link={rfProfileData.link}
          saving={snap.updateLink.isPending || snap.deleteLink.isPending || snap.createLink.isPending}
          onFocusNode={handleFocusNode}
          onUpdateLink={handleUpdateLink}
          onDeleteLink={handleDeleteLink}
          onMaterializeLink={handleMaterializeLink}
          onBackToInspector={
            rfProfileData.fromNode
              ? () => {
                  setRfDockForcedKey(null)
                  setRfDockDismissedKey(rfProfileData.selectionKey)
                }
              : undefined
          }
          onClose={() => {
            setRfDockForcedKey(null)
            if (rfProfileData.fromNode) {
              setRfDockDismissedKey(rfProfileData.selectionKey)
            } else {
              setSelection(null)
            }
          }}
        />
      )}

      {/* Aviso interactivo para trazado PtP */}
      {editing && !presentation && geoTool === 'add-ptp' && !draftStationPos && (
        <div className="pointer-events-none absolute top-[68px] left-1/2 z-[560] -translate-x-1/2 rounded-full border border-teal-500/40 bg-teal-500/15 px-4 py-1.5 text-xs font-medium text-teal-200 shadow-lg backdrop-blur-md">
          {!draftApPos
            ? 'Paso 1/2: Haz clic en el mapa para ubicar el AP del enlace PtP.'
            : 'Paso 2/2: Haz clic en el mapa para ubicar la antena estación.'}
        </div>
      )}
      {editing && !presentation && geoTool === 'add-ap' && !draftApPos && (
        <div className="pointer-events-none absolute top-[68px] left-1/2 z-[560] -translate-x-1/2 rounded-full border border-orange-500/40 bg-orange-500/15 px-4 py-1.5 text-xs font-medium text-orange-200 shadow-lg backdrop-blur-md">
          Haz clic en el mapa donde deseas ubicar el nuevo AP sectorial.
        </div>
      )}

      {/* Notificación discreta (toast) */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-[1100] rounded-xl border px-4 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md animate-fade-in ${
            toast.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
              : 'border-red-500/40 bg-red-500/15 text-red-200'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Modales de alta/edición AP y PtP */}
      {geoTool === 'add-ap' && draftApPos && (
        <ApFormModal
          pos={draftApPos}
          routers={modalRouters}
          accessPoints={modalAps}
          saving={snap.createAp.isPending}
          error={modalError}
          onClose={cancelDrafts}
          onSave={handleSaveNewAp}
        />
      )}

      {geoTool === 'add-ptp' && draftApPos && draftStationPos && (
        <PtpFormModal
          apPos={draftApPos}
          stationPos={draftStationPos}
          routers={modalRouters}
          accessPoints={modalAps}
          saving={snap.createPtp.isPending}
          error={modalError}
          onClose={cancelDrafts}
          onSave={handleSaveNewPtp}
        />
      )}

      {editingAp && (
        <ApFormModal
          key={editingAp.id}
          pos={{ lat: editingAp.latitude ?? 0, lng: editingAp.longitude ?? 0 }}
          initial={{
            name: editingAp.name,
            ip: editingAp.ip,
            frequency_mhz: editingAp.frequency_mhz,
            channel_width_mhz: editingAp.channel_width_mhz,
            rotation_deg: editingAp.rotation_deg,
          }}
          excludeApIds={[editingAp.id]}
          routers={modalRouters}
          accessPoints={modalAps}
          saving={snap.updateAp.isPending || snap.deleteAp.isPending}
          error={modalError}
          onClose={() => {
            setEditingAp(null)
            setModalError(null)
          }}
          onSave={handleSaveEditAp}
          onDelete={() => handleDeleteAp(editingAp)}
        />
      )}

      {/* Modal de vistas y presentaciones */}
      <ViewsModal
        open={viewsModalOpen}
        onClose={() => setViewsModalOpen(false)}
        views={viewsApi.views}
        activeView={activeView}
        snapshot={snap.snapshot}
        currentMode={viewMode}
        currentMapStyle={mapStyle}
        currentFilters={filters}
        currentPositions={savedPositions}
        saving={viewsApi.createView.isPending || viewsApi.updateView.isPending || viewsApi.deleteView.isPending}
        onLoadView={applyView}
        onCreateView={async (payload: MapViewPayload) => {
          const created = await viewsApi.createView.mutateAsync(payload)
          applyView(created)
          showToast('ok', `Vista "${created.name}" guardada`)
        }}
        onUpdateView={async (id, payload) => {
          const updated = await viewsApi.updateView.mutateAsync({ id, ...payload })
          if (activeView?.id === id) setActiveView(updated)
          showToast('ok', 'Vista actualizada')
        }}
        onDeleteView={async (id) => {
          await viewsApi.deleteView.mutateAsync(id)
          if (activeView?.id === id) applyView(null)
          showToast('ok', 'Vista eliminada')
        }}
      />

      {/* Modal de exportación PNG / SVG / PDF */}
      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        stageRef={stageRef}
        companyName={companyName}
        defaultTitle={activeView ? activeView.name : `${companyName} — Topología de Red`}
        viewMode={viewMode}
        statsSummary={statsSummary}
        backgroundColor={viewMode === 'topology' && canvasIsLight ? '#f1f5f9' : '#070b14'}
      />
    </div>
  )
}
