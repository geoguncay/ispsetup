/**
 * NetworkMapWorkspace — Workspace unificado NOC de Mapa Geográfico + Lienzo de Topología + Presentaciones.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { WorkspaceTopBarSection } from './workspace/sections/WorkspaceTopBarSection'
import { WorkspaceFiltersSection } from './workspace/sections/WorkspaceFiltersSection'
import { WorkspaceStageSection } from './workspace/sections/WorkspaceStageSection'
import { WorkspaceInspectorSection } from './workspace/sections/WorkspaceInspectorSection'
import { WorkspaceRfDockSection } from './workspace/sections/WorkspaceRfDockSection'
import { WorkspaceOverlaysSection } from './workspace/sections/WorkspaceOverlaysSection'
import { WorkspaceApModalsSection } from './workspace/sections/WorkspaceApModalsSection'
import { WorkspaceViewsModalSection } from './workspace/sections/WorkspaceViewsModalSection'
import { WorkspaceExportSection } from './workspace/sections/WorkspaceExportSection'
import { useMapSnapshot } from './hooks/useMapSnapshot'
import { useMapViews } from './hooks/useMapViews'
import { useCanvasTheme, useMapTheme } from './hooks/useCanvasTheme'
import { persistMapPreferences, readStoredMapPreferences } from './hooks/useMapPreferences'
import { filterSnapshot } from './utils/filterSnapshot'
import { buildLayerDevices, extractApiError, mergeFilters, nodeHasCoordinates } from './utils/mapHelpers'
import { buildRfProfileData } from './utils/rfProfileData'
import { type MovingNodeTarget } from './geo/GeoMapView'
import type { SectorCoveragePatch } from './geo/SectorCoverageLayer'
import { DEFAULT_FILTERS, makeNodeKey, type MapFiltersState, type MapStyle, type MapViewItem, type MediumFilter, type NodeType, type SelectionTarget, type ViewMode } from './types'
import { useGeoDraftFlow } from './workspace/useGeoDraftFlow'
import { useMapMutations } from './workspace/useMapMutations'
interface Props {
  initialMedium?: MediumFilter
  initialMode?: ViewMode
}

export function NetworkMapWorkspace({ initialMedium = 'all', initialMode }: Props) {
  const [searchParams] = useSearchParams()
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'admin'

  const paramMode = searchParams.get('mode') as ViewMode | null
  const validParamMode = paramMode && ['map', 'topology', 'split'].includes(paramMode) ? paramMode : null
  const defaultMode: ViewMode = validParamMode ?? initialMode ?? (initialMedium === 'all' ? 'split' : 'map')

  const [viewMode, setViewMode] = useState<ViewMode>(defaultMode)
  const [mapStyle, setMapStyle] = useState<MapStyle>(() => readStoredMapPreferences().mapStyle)
  const { canvasTheme, setCanvasTheme, isLight: canvasIsLight } = useCanvasTheme()
  const { mapTheme, setMapTheme, isLight: mapIsLight } = useMapTheme()
  const [rfDockDismissedKey, setRfDockDismissedKey] = useState<string | null>(null)
  const [rfDockForcedKey, setRfDockForcedKey] = useState<string | null>(null)
  const [filters, setFilters] = useState<MapFiltersState>(() => {
    const stored = readStoredMapPreferences()
    return {
      ...DEFAULT_FILTERS,
      medium: initialMedium,
      layers: stored.layers,
      showSectors: stored.showSectors,
      sectorOpacity: stored.sectorOpacity,
      sectorInvertPalette: stored.sectorInvertPalette,
      showTraffic: stored.showTraffic,
      layoutDirection: stored.layoutDirection,
      hiddenNodes: stored.hiddenNodes,
    }
  })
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
  const [movingNode, setMovingNode] = useState<MovingNodeTarget | null>(null)
  const [liveCoverage, setLiveCoverage] = useState<Record<string, SectorCoveragePatch>>({})

  const workspaceRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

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

  const {
    geoTool,
    setGeoTool,
    draftApPos,
    setDraftApPos,
    draftStationPos,
    setDraftStationPos,
    editingAp,
    setEditingAp,
    modalError,
    setModalError,
    cancelDrafts,
    handleQuickAddAp,
    handleQuickAddPtp,
    handleGeoMapClick,
    handleSaveNewAp,
    handleSaveNewPtp,
    handleSaveEditAp,
  } = useGeoDraftFlow(snap, showToast)

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(t)
  }, [toast])

  const handleVisualFiltersChange = useCallback((next: MapFiltersState) => {
    setFilters(next)
    persistMapPreferences({
      layers: next.layers,
      showSectors: next.showSectors,
      sectorOpacity: next.sectorOpacity,
      sectorInvertPalette: next.sectorInvertPalette,
      showTraffic: next.showTraffic,
      layoutDirection: next.layoutDirection,
      hiddenNodes: next.hiddenNodes,
    })
  }, [])

  const handleMapStyleChange = useCallback((nextStyle: MapStyle) => {
    setMapStyle(nextStyle)
    persistMapPreferences({ mapStyle: nextStyle })
  }, [])

  // Sincronizar cambios de ruta (/maps vs /maps/radio vs /maps/fiber) sin cascading effect
  const routeKey = `${initialMedium}|${validParamMode ?? ''}`
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey)
  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey)
    setFilters((prev) => ({ ...prev, medium: initialMedium }))
    setGeoTool('select')
    setDraftApPos(null)
    setDraftStationPos(null)
    if (initialMedium !== 'all') {
      setViewMode(validParamMode ?? 'map')
      setActiveView(null)
      setIncludedNodes(null)
    }
  }

  const applyView = useCallback(
    (view: MapViewItem | null) => {
      setActiveView(view)
      setHasUnsavedLayout(false)
      if (!view) {
        setIncludedNodes(null)
        setSavedPositions({})
        return
      }
      setViewMode(view.view_mode)
      if (view.map_style === 'dark') {
        setMapStyle('streets')
        setMapTheme('dark')
      } else {
        setMapStyle(view.map_style)
      }
      setFilters(mergeFilters(DEFAULT_FILTERS, view.filters))
      setSavedPositions(view.node_positions ?? {})
      setIncludedNodes(view.included_nodes ?? null)
    },
    [setMapTheme],
  )

  // Cargar vista predeterminada o ?view=<id> al iniciar /maps
  const [appliedInitialView, setAppliedInitialView] = useState(false)
  if (!appliedInitialView && !viewsApi.isLoading && initialMedium === 'all') {
    setAppliedInitialView(true)
    const requestedId = searchParams.get('view')
    const found = requestedId
      ? viewsApi.views.find((v) => v.id === requestedId)
      : viewsApi.views.find((v) => v.is_default)
    if (found) applyView(found)
  }

  // Cancelar reubicación rápida o trazado AP/PtP con tecla Escape
  useEffect(() => {
    if (!movingNode && geoTool === 'select') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (movingNode) setMovingNode(null)
        if (geoTool !== 'select' && !draftStationPos) {
          setDraftApPos(null)
          setDraftStationPos(null)
          setModalError(null)
          setGeoTool('select')
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [movingNode, geoTool, draftStationPos, setDraftApPos, setDraftStationPos, setModalError, setGeoTool])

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

  const scopedForLayers = useMemo(
    () =>
      filterSnapshot(
        snap.snapshot,
        {
          ...DEFAULT_FILTERS,
          siteId: filters.siteId,
          routerId: filters.routerId,
          medium: filters.medium,
        },
        includedNodes,
      ),
    [snap.snapshot, filters.siteId, filters.routerId, filters.medium, includedNodes],
  )

  const layerDevices = useMemo(() => buildLayerDevices(scopedForLayers), [scopedForLayers])

  const counts = useMemo(
    () => ({
      load_balancers: layerDevices.load_balancers.length,
      routers: layerDevices.routers.length,
      aps: layerDevices.aps.length,
      ptp: layerDevices.ptp.length,
      clients: layerDevices.clients.length,
      links: scopedForLayers.links.length,
    }),
    [layerDevices, scopedForLayers.links.length],
  )

  const activeLayerCount = useMemo(() => {
    const hiddenLayers = Object.values(filters.layers).filter((v) => !v).length
    const hiddenIndiv = filters.hiddenNodes?.length ?? 0
    return hiddenLayers + hiddenIndiv + (includedNodes && includedNodes.length > 0 ? 1 : 0)
  }, [filters.layers, filters.hiddenNodes, includedNodes])

  const handleSelectTarget = useCallback((target: SelectionTarget) => {
    setSelection(target)
    if (target) {
      setFiltersOpen(false)
    }
  }, [])

  const handleFocusNode = useCallback(
    (nodeType: NodeType, id: string) => {
      const key = makeNodeKey(nodeType, id)
      if (filters.hiddenNodes.includes(key)) {
        const nextHidden = filters.hiddenNodes.filter((k) => k !== key)
        setFilters({ ...filters, hiddenNodes: nextHidden })
        persistMapPreferences({ hiddenNodes: nextHidden })
      }
      setFiltersOpen(false)
      setSelection({ kind: 'node', nodeType, id })
      setFocusTarget({ key, nonce: Date.now() })
      if (viewMode !== 'topology' && !nodeHasCoordinates(snap.snapshot, nodeType, id)) {
        showToast('err', 'Este equipo no tiene ubicación asignada. Usa "Mover en mapa" en el inspector para ubicarlo.')
      }
    },
    [snap.snapshot, viewMode, showToast, filters],
  )

  const handleStartMoveNode = useCallback(
    (type: NodeType, id: string, name: string) => {
      if (!isAdmin && (type === 'router' || type === 'load_balancer')) return
      setMovingNode((cur) => (cur && cur.type === type && cur.id === id ? null : { type, id, name }))
      if (viewMode === 'topology') setViewMode('split')
    },
    [isAdmin, viewMode],
  )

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
    } catch (err) {
      showToast('err', extractApiError(err, 'No se pudo guardar la vista'))
    }
  }

  const {
    handleCreateLink,
    handleUpdateLink,
    handleDeleteLink,
    handleMaterializeLink,
    handleMoveLocation,
    handlePreviewApCoverage,
    handleUpdateApCoverage,
    handleDeleteAp,
  } = useMapMutations({ snap, showToast, setSelection, setEditingAp, setLiveCoverage })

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
          antenna_height_m: a.antenna_height_m,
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

  const rfProfileData = useMemo(
    () => buildRfProfileData(snap.snapshot, selection),
    [snap.snapshot, selection],
  )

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
      <WorkspaceTopBarSection
        activeLayerCount={activeLayerCount}
        activeView={activeView}
        applyView={applyView}
        cancelDrafts={cancelDrafts}
        companyName={companyName}
        editing={editing}
        setEditing={setEditing}
        enterPresentation={enterPresentation}
        exitPresentation={exitPresentation}
        filtered={filtered}
        filters={filters}
        setFilters={setFilters}
        filtersOpen={filtersOpen}
        setFiltersOpen={setFiltersOpen}
        handleFocusNode={handleFocusNode}
        handleQuickSaveView={handleQuickSaveView}
        hasUnsavedLayout={hasUnsavedLayout}
        presentation={presentation}
        setExportModalOpen={setExportModalOpen}
        setViewMode={setViewMode}
        setViewsModalOpen={setViewsModalOpen}
        snap={snap}
        viewMode={viewMode}
        viewsApi={viewsApi}
        initialMedium={initialMedium}
      />

      <WorkspaceFiltersSection
        filters={filters}
        filtersOpen={filtersOpen}
        setFiltersOpen={setFiltersOpen}
        presentation={presentation}
        viewMode={viewMode}
        counts={counts}
        handleAutoLayout={handleAutoLayout}
        handleMapStyleChange={handleMapStyleChange}
        handleVisualFiltersChange={handleVisualFiltersChange}
        layerDevices={layerDevices}
        mapStyle={mapStyle}
        savedPositions={savedPositions}
      />

      <WorkspaceStageSection
        editing={editing}
        filtered={filtered}
        filters={filters}
        presentation={presentation}
        viewMode={viewMode}
        handleAutoLayout={handleAutoLayout}
        handleVisualFiltersChange={handleVisualFiltersChange}
        mapStyle={mapStyle}
        savedPositions={savedPositions}
        canvasIsLight={canvasIsLight}
        canvasTheme={canvasTheme}
        setCanvasTheme={setCanvasTheme}
        draftApPos={draftApPos}
        draftStationPos={draftStationPos}
        filterFitKey={filterFitKey}
        focusTarget={focusTarget}
        geoTool={geoTool}
        handleCreateLink={handleCreateLink}
        handleDeleteLink={handleDeleteLink}
        handleGeoMapClick={handleGeoMapClick}
        handleQuickAddAp={handleQuickAddAp}
        handleQuickAddPtp={handleQuickAddPtp}
        handleMoveLocation={handleMoveLocation}
        handlePositionsChange={handlePositionsChange}
        handlePreviewApCoverage={handlePreviewApCoverage}
        handleSelectTarget={handleSelectTarget}
        handleStartMoveNode={handleStartMoveNode}
        handleUpdateApCoverage={handleUpdateApCoverage}
        isAdmin={isAdmin}
        layoutNonce={layoutNonce}
        liveCoverage={liveCoverage}
        mapIsLight={mapIsLight}
        mapTheme={mapTheme}
        setMapTheme={setMapTheme}
        movingNode={movingNode}
        setMovingNode={setMovingNode}
        selectedSiteCoord={selectedSiteCoord}
        selection={selection}
        stageRef={stageRef}
      />

      <WorkspaceInspectorSection
        editing={editing}
        filtersOpen={filtersOpen}
        handleFocusNode={handleFocusNode}
        presentation={presentation}
        setViewMode={setViewMode}
        snap={snap}
        viewMode={viewMode}
        handleDeleteLink={handleDeleteLink}
        handlePreviewApCoverage={handlePreviewApCoverage}
        handleStartMoveNode={handleStartMoveNode}
        handleUpdateApCoverage={handleUpdateApCoverage}
        isAdmin={isAdmin}
        liveCoverage={liveCoverage}
        movingNode={movingNode}
        selection={selection}
        setSelection={setSelection}
        handleDeleteAp={handleDeleteAp}
        handleMaterializeLink={handleMaterializeLink}
        handleUpdateLink={handleUpdateLink}
        rfProfileData={rfProfileData}
        setEditingAp={setEditingAp}
        setRfDockDismissedKey={setRfDockDismissedKey}
        setRfDockForcedKey={setRfDockForcedKey}
        showRfDock={showRfDock}
      />

      <WorkspaceRfDockSection
        handleFocusNode={handleFocusNode}
        snap={snap}
        handleDeleteLink={handleDeleteLink}
        handleStartMoveNode={handleStartMoveNode}
        movingNode={movingNode}
        setSelection={setSelection}
        handleMaterializeLink={handleMaterializeLink}
        handleUpdateLink={handleUpdateLink}
        rfProfileData={rfProfileData}
        setRfDockDismissedKey={setRfDockDismissedKey}
        setRfDockForcedKey={setRfDockForcedKey}
        showRfDock={showRfDock}
      />

      <WorkspaceOverlaysSection
        cancelDrafts={cancelDrafts}
        presentation={presentation}
        draftApPos={draftApPos}
        draftStationPos={draftStationPos}
        geoTool={geoTool}
        toast={toast}
      />

      <WorkspaceApModalsSection
        cancelDrafts={cancelDrafts}
        snap={snap}
        draftApPos={draftApPos}
        draftStationPos={draftStationPos}
        geoTool={geoTool}
        handleDeleteAp={handleDeleteAp}
        setEditingAp={setEditingAp}
        editingAp={editingAp}
        modalAps={modalAps}
        modalRouters={modalRouters}
        modalError={modalError}
        setModalError={setModalError}
        handleSaveEditAp={handleSaveEditAp}
        handleSaveNewAp={handleSaveNewAp}
        handleSaveNewPtp={handleSaveNewPtp}
      />

      <WorkspaceViewsModalSection
        activeView={activeView}
        applyView={applyView}
        filters={filters}
        setViewsModalOpen={setViewsModalOpen}
        snap={snap}
        viewMode={viewMode}
        viewsApi={viewsApi}
        mapStyle={mapStyle}
        savedPositions={savedPositions}
        setActiveView={setActiveView}
        showToast={showToast}
        viewsModalOpen={viewsModalOpen}
      />

      <WorkspaceExportSection
        activeView={activeView}
        companyName={companyName}
        filtered={filtered}
        filters={filters}
        setExportModalOpen={setExportModalOpen}
        snap={snap}
        viewMode={viewMode}
        canvasIsLight={canvasIsLight}
        mapIsLight={mapIsLight}
        stageRef={stageRef}
        statsSummary={statsSummary}
        exportModalOpen={exportModalOpen}
      />
    </div>
  )
}
