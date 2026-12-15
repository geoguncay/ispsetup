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
import { useCanvasTheme, useMapTheme } from './hooks/useCanvasTheme'
import { persistMapPreferences, readStoredMapPreferences } from './hooks/useMapPreferences'
import { filterSnapshot } from './utils/filterSnapshot'
import { buildLayerDevices, extractApiError, mergeFilters, nodeHasCoordinates } from './utils/mapHelpers'
import { buildRfProfileData } from './utils/rfProfileData'
import { TopCommandBar } from './components/TopCommandBar'
import { AlertsPanel } from './components/AlertsPanel'
import { FiltersPanel } from './components/FiltersPanel'
import { InspectorPanel } from './components/InspectorPanel'
import { ViewsModal } from './components/ViewsModal'
import { ExportModal } from './components/ExportModal'
import { PresentationHud } from './components/PresentationHud'
import { RfLinkProfileDock } from './components/RfLinkProfileDock'
import { TopologyCanvas } from './canvas/TopologyCanvas'
import { GeoMapView, type GeoTool, type MovingNodeTarget } from './geo/GeoMapView'
import type { SectorCoveragePatch } from './geo/SectorCoverageLayer'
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
  const [alertsOpen, setAlertsOpen] = useState(false)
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
  const [liveCoverage, setLiveCoverage] = useState<Record<string, SectorCoveragePatch>>({})
  const [modalError, setModalError] = useState<string | null>(null)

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
  }, [movingNode, geoTool, draftStationPos])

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
    setAlertsOpen(false)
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
      setAlertsOpen(false)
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
      setAlertsOpen(false)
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
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo crear el enlace')),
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
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo actualizar el enlace')),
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
        onError: (err) => showToast('err', extractApiError(err, 'No se pudo eliminar el enlace')),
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
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo mover la ubicación')),
          onSettled,
        },
      )
    },
    [snap.moveLocation, showToast],
  )

  const handlePreviewApCoverage = useCallback((id: string, patch: SectorCoveragePatch) => {
    setLiveCoverage((prev) => ({ ...prev, [id]: patch }))
  }, [])

  const handleUpdateApCoverage = useCallback(
    (
      id: string,
      patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
      onSettled?: () => void,
    ) => {
      snap.updateAp.mutate(
        { id, ...patch },
        {
          onSuccess: () => showToast('ok', 'Parámetros del AP actualizados'),
          onError: (err) => showToast('err', extractApiError(err, 'No se pudo actualizar el AP')),
          onSettled: () => {
            setLiveCoverage((prev) => {
              if (!(id in prev)) return prev
              const next = { ...prev }
              delete next[id]
              return next
            })
            onSettled?.()
          },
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
        onError: (err) => showToast('err', extractApiError(err, 'No se pudo eliminar el AP')),
      })
    },
    [snap.deleteAp, showToast],
  )

  // Flujo de creación de AP / PtP sobre el mapa geográfico
  const cancelDrafts = () => {
    setDraftApPos(null)
    setDraftStationPos(null)
    setModalError(null)
    setGeoTool('select')
  }

  const handleQuickAddAp = (lat: number, lng: number) => {
    setModalError(null)
    setDraftStationPos(null)
    setGeoTool('add-ap')
    setDraftApPos({ lat, lng })
  }

  const handleQuickAddPtp = (lat: number, lng: number) => {
    setModalError(null)
    setDraftStationPos(null)
    setGeoTool('add-ptp')
    setDraftApPos({ lat, lng })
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
        antenna_height_m: v.antenna_height_m,
        connect_to: v.connect_to,
      },
      {
        onSuccess: () => {
          cancelDrafts()
          showToast('ok', `AP "${v.name}" creado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo crear el AP')),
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
          showToast('ok', `Enlace PtP "${v.ap.name} ↔ ${v.station.name}" creado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo crear el enlace PtP')),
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
        antenna_height_m: v.antenna_height_m,
      },
      {
        onSuccess: () => {
          setEditingAp(null)
          setModalError(null)
          showToast('ok', `AP "${v.name}" actualizado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo actualizar el AP')),
      },
    )
  }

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
          onToggleFilters={() => {
            setFiltersOpen((v) => {
              if (!v) setAlertsOpen(false)
              return !v
            })
          }}
          alertsOpen={alertsOpen}
          onToggleAlerts={() => {
            setAlertsOpen((v) => {
              if (!v) setFiltersOpen(false)
              return !v
            })
          }}
          activeLayerCount={activeLayerCount}
          editing={editing}
          onToggleEditing={() => {
            setEditing((e) => {
              if (e) cancelDrafts()
              return !e
            })
          }}
          fetching={snap.isFetching}
          onRefresh={() => snap.refetch()}
          onFocusNode={handleFocusNode}
        />
      )}

      {/* Panel flotante de alertas de red */}
      {!presentation && (
        <AlertsPanel
          open={alertsOpen}
          onClose={() => setAlertsOpen(false)}
          alerts={filtered.alerts}
          onFocusNode={handleFocusNode}
        />
      )}

      {/* Panel flotante de filtros y capas */}
      {!presentation && (
        <FiltersPanel
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          filters={filters}
          onChange={handleVisualFiltersChange}
          mapStyle={mapStyle}
          onMapStyleChange={handleMapStyleChange}
          viewMode={viewMode}
          counts={counts}
          layerDevices={layerDevices}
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
              onToggleInvertSectorPalette={() =>
                handleVisualFiltersChange({
                  ...filters,
                  sectorInvertPalette: !filters.sectorInvertPalette,
                })
              }
              mapStyle={mapStyle}
              mapTheme={mapTheme}
              onMapThemeChange={setMapTheme}
              isLight={mapIsLight}
              editing={editing}
              presentation={presentation}
              selection={selection}
              onSelect={handleSelectTarget}
              onMoveLocation={handleMoveLocation}
              onStartMoveNode={handleStartMoveNode}
              liveCoverage={liveCoverage}
              onPreviewApCoverage={handlePreviewApCoverage}
              onUpdateApCoverage={handleUpdateApCoverage}
              movingNode={movingNode}
              onCancelMoving={() => setMovingNode(null)}
              geoTool={geoTool}
              ptpDraftAp={draftApPos}
              ptpDraftStation={draftStationPos}
              onMapClick={handleGeoMapClick}
              onQuickAddAp={handleQuickAddAp}
              onQuickAddPtp={handleQuickAddPtp}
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
              onSelect={handleSelectTarget}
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

      {/* Inspector lateral derecho (en móvil: bottom sheet; oculto si Capas o Alertas está abierto) */}
      {!presentation && !showRfDock && !filtersOpen && !alertsOpen && (
        <InspectorPanel
          selection={selection}
          snapshot={snap.snapshot}
          editing={editing}
          onClose={() => setSelection(null)}
          onFocusNode={handleFocusNode}
          liveCoverage={liveCoverage}
          onPreviewApCoverage={handlePreviewApCoverage}
          onUpdateApCoverage={handleUpdateApCoverage}
          onEditAp={(ap) => setEditingAp(ap)}
          onDeleteAp={handleDeleteAp}
          onUpdateLink={handleUpdateLink}
          onDeleteLink={handleDeleteLink}
          onMaterializeLink={handleMaterializeLink}
          canOpenRfProfile={Boolean(rfProfileData)}
          movingNodeKey={movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null}
          isAdmin={isAdmin}
          onStartMoveNode={handleStartMoveNode}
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
          movingNodeKey={movingNode ? makeNodeKey(movingNode.type, movingNode.id) : null}
          onStartMoveNode={handleStartMoveNode}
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
      {!presentation && geoTool === 'add-ptp' && !draftStationPos && (
        <div className="absolute top-[60px] sm:top-[68px] left-1/2 z-[560] -translate-x-1/2 flex flex-wrap items-center justify-center gap-2 w-[calc(100%-1.5rem)] sm:w-auto max-w-md rounded-2xl sm:rounded-full border border-teal-500/40 bg-slate-950/90 px-3.5 sm:px-4 py-1.5 text-center sm:text-left text-xs font-medium text-teal-200 shadow-lg backdrop-blur-md">
          <span>
            {!draftApPos
              ? 'Paso 1/2: Haz clic en el mapa para ubicar el AP del enlace PtP.'
              : 'Paso 2/2: Haz clic en el mapa para ubicar la antena estación.'}
          </span>
          <button
            type="button"
            onClick={cancelDrafts}
            className="rounded-full bg-teal-500/20 px-2 py-0.5 text-[11px] font-semibold text-teal-100 hover:bg-teal-500/35 transition-colors"
          >
            Cancelar (Esc)
          </button>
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
            antenna_height_m: editingAp.antenna_height_m,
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

      {/* Modal de exportación PNG / SVG / PDF / KMZ */}
      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        stageRef={stageRef}
        companyName={companyName}
        defaultTitle={activeView ? activeView.name : `${companyName} — Topología de Red`}
        viewMode={viewMode}
        statsSummary={statsSummary}
        filtered={filtered}
        sites={
          filters.siteId
            ? (snap.snapshot?.sites ?? []).filter((s) => s.id === filters.siteId)
            : (snap.snapshot?.sites ?? [])
        }
        defaultIncludeSectors={filters.showSectors}
        backgroundColor={
          (viewMode === 'topology' && canvasIsLight) || (viewMode === 'map' && mapIsLight)
            ? '#f1f5f9'
            : '#070b14'
        }
      />
    </div>
  )
}
