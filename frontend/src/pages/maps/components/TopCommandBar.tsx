/**
 * TopCommandBar — Barra flotante estilo NOC para vistas, modos, búsqueda global, KPIs y acciones.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bookmark,
  Building2,
  Columns2,
  Download,
  FolderKanban,
  Layers,
  Map as MapIcon,
  Maximize2,
  Network,
  Pencil,
  RefreshCw,
  RotateCcw,
  Router as RouterIcon,
  Save,
  Search,
  X,
} from 'lucide-react'
import type {
  MapFiltersState,
  MapViewItem,
  MediumFilter,
  NodeType,
  TopologySnapshot,
  ViewMode,
} from '../types'
import { makeNodeKey } from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

export interface SearchMatch {
  key: string
  nodeType: NodeType
  id: string
  label: string
  detail: string
  kindLabel: string
  status?: string
}

interface Props {
  snapshot: TopologySnapshot | undefined
  filtered: FilteredTopology
  viewMode: ViewMode
  onViewModeChange: (m: ViewMode) => void
  views: MapViewItem[]
  activeView: MapViewItem | null
  hasUnsavedLayout: boolean
  onSelectView: (view: MapViewItem | null) => void
  onQuickSaveView: () => void
  onOpenViewsModal: () => void
  onOpenExportModal: () => void
  onEnterPresentation: () => void
  filters: MapFiltersState
  onFiltersChange: (next: MapFiltersState) => void
  hideMediumFilter?: boolean
  defaultMedium?: MediumFilter
  filtersOpen: boolean
  onToggleFilters: () => void
  alertsOpen: boolean
  onToggleAlerts: () => void
  activeLayerCount: number
  editing: boolean
  onToggleEditing: () => void
  fetching: boolean
  onRefresh: () => void
  onFocusNode: (nodeType: NodeType, id: string) => void
}

const MODE_OPTIONS: { id: ViewMode; label: string; icon: typeof MapIcon }[] = [
  { id: 'map', label: 'Mapa', icon: MapIcon },
  { id: 'topology', label: 'Topología', icon: Network },
  { id: 'split', label: 'Dividido', icon: Columns2 },
]

export function TopCommandBar({
  snapshot,
  filtered,
  viewMode,
  onViewModeChange,
  views,
  activeView,
  hasUnsavedLayout,
  onSelectView,
  onQuickSaveView,
  onOpenViewsModal,
  onOpenExportModal,
  onEnterPresentation,
  filters,
  onFiltersChange,
  hideMediumFilter = false,
  defaultMedium = 'all',
  filtersOpen,
  onToggleFilters,
  alertsOpen,
  onToggleAlerts,
  activeLayerCount,
  editing,
  onToggleEditing,
  fetching,
  onRefresh,
  onFocusNode,
}: Props) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const searchRef = useRef<HTMLDivElement>(null)
  const mobileSearchRef = useRef<HTMLDivElement>(null)
  const viewsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        (!searchRef.current || !searchRef.current.contains(target)) &&
        (!mobileSearchRef.current || !mobileSearchRef.current.contains(target))
      ) {
        setSearchOpen(false)
      }
      if (viewsRef.current && !viewsRef.current.contains(target)) setViewsOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  // Resumen en vivo de salud de infraestructura
  const health = useMemo(() => {
    const infra = [
      ...filtered.loadBalancers.map((d) => d.status),
      ...filtered.routers.map((d) => d.status),
      ...filtered.accessPoints.map((d) => d.status),
    ]
    let online = 0
    let degraded = 0
    let offline = 0
    for (const s of infra) {
      if (s === 'online') online += 1
      else if (s === 'degraded' || s === 'tunnel_down') degraded += 1
      else if (s === 'offline' || s === 'no_internet') offline += 1
    }
    return { online, degraded, offline, total: infra.length }
  }, [filtered])

  // Índice de búsqueda global sobre todo el snapshot
  const searchItems = useMemo<SearchMatch[]>(() => {
    if (!snapshot) return []
    return [
      ...snapshot.load_balancers.map((lb) => ({
        key: makeNodeKey('load_balancer', lb.id),
        nodeType: 'load_balancer' as const,
        id: lb.id,
        label: lb.name,
        detail: [lb.lan_ip || lb.ip, lb.site_name].filter(Boolean).join(' · '),
        kindLabel: 'Balanceador',
        status: lb.status,
      })),
      ...snapshot.routers.map((r) => ({
        key: makeNodeKey('router', r.id),
        nodeType: 'router' as const,
        id: r.id,
        label: r.name,
        detail: [r.lan_ip || r.ip, r.site_name].filter(Boolean).join(' · '),
        kindLabel: 'Router',
        status: r.status,
      })),
      ...snapshot.access_points.map((a) => ({
        key: makeNodeKey('ap', a.id),
        nodeType: 'ap' as const,
        id: a.id,
        label: a.name,
        detail: [a.ip, a.ssid, a.site_name].filter(Boolean).join(' · '),
        kindLabel: a.role === 'station' ? 'Estación PtP' : a.link_mode === 'ptp' ? 'AP PtP' : 'AP Sector',
        status: a.status,
      })),
      ...snapshot.clients.map((c) => ({
        key: makeNodeKey('client', c.id),
        nodeType: 'client' as const,
        id: c.id,
        label: c.full_name,
        detail: [c.cedula, c.ip, c.plan_name].filter(Boolean).join(' · '),
        kindLabel: c.medium === 'fiber' ? 'Cliente Fibra' : 'Cliente Radio',
        status: c.connection_online === true ? 'online' : c.connection_online === false ? 'offline' : undefined,
      })),
    ]
  }, [snapshot])

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return searchItems
      .filter((it) => it.label.toLowerCase().includes(q) || it.detail.toLowerCase().includes(q) || it.kindLabel.toLowerCase().includes(q))
      .slice(0, 10)
  }, [searchItems, searchQuery])

  const hasQuickFilters = Boolean(
    filters.siteId || filters.routerId || (!hideMediumFilter && filters.medium !== defaultMedium),
  )
  const sites = snapshot?.sites ?? []
  const routers = snapshot?.routers ?? []

  const renderSearchResults = () => (
    <div className="absolute left-0 right-0 top-full mt-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-card/95 p-1 shadow-2xl backdrop-blur-md">
      {searchResults.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-muted-foreground">Sin coincidencias</p>
      ) : (
        searchResults.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => {
              onFocusNode(item.nodeType, item.id)
              setSearchOpen(false)
              setMobileSearchOpen(false)
              setSearchQuery('')
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-secondary/70 transition-colors"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                {item.status && <span className={`status-dot ${item.status}`} />}
                <span className="truncate font-medium text-foreground">{item.label}</span>
              </div>
              {item.detail && <div className="truncate text-[10px] font-mono text-muted-foreground">{item.detail}</div>}
            </div>
            <span className="shrink-0 rounded-full border border-border/60 bg-secondary/50 px-2 py-0.5 text-[10px] text-muted-foreground">
              {item.kindLabel}
            </span>
          </button>
        ))
      )}
    </div>
  )

  return (
    // Top bar Command Map (una sola fila compacta en móvil + buscador desplegable)
    <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 sm:top-3 sm:left-3 sm:right-3 z-[600] flex flex-col gap-2">
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Izquierda: Selector de vistas + Switcher de modo */}
        <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 rounded-xl border border-border/70 bg-card/90 px-1.5 sm:px-2 py-1 sm:py-1.5 shadow-xl backdrop-blur-md min-w-0">
          {/* Selector de vistas guardadas */}
          <div ref={viewsRef} className="relative">
            <button
              type="button"
              onClick={() => setViewsOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg px-2 sm:px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-secondary/70 transition-colors max-w-[120px] sm:max-w-[200px]"
              title="Vistas y presentaciones guardadas"
            >
              <Bookmark className="h-3.5 w-3.5 text-brand-400 shrink-0" />
              <span className="hidden sm:inline truncate">{activeView ? activeView.name : 'Red completa'}</span>
              {hasUnsavedLayout && <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" title="Cambios sin guardar" />}
            </button>

            {viewsOpen && (
              <div className="absolute left-0 top-full mt-2 w-[min(18rem,calc(100vw-1.5rem))] rounded-xl border border-border bg-card/95 p-1.5 shadow-2xl backdrop-blur-md">
                <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Vistas y Presentaciones
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSelectView(null)
                    setViewsOpen(false)
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${!activeView ? 'bg-primary/15 text-primary font-semibold' : 'text-foreground hover:bg-secondary/60'
                    }`}
                >
                  <span className="flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5" />
                    Red completa (en vivo)
                  </span>
                </button>

                {views.length > 0 && <div className="my-1 border-t border-border/50" />}
                <div className="max-h-56 overflow-y-auto space-y-0.5">
                  {views.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => {
                        onSelectView(v)
                        setViewsOpen(false)
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${activeView?.id === v.id
                        ? 'bg-primary/15 text-primary font-semibold'
                        : 'text-foreground hover:bg-secondary/60'
                        }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{v.name}</span>
                        {v.description && <span className="block truncate text-[10px] text-muted-foreground">{v.description}</span>}
                      </span>
                      {v.is_default && (
                        <span className="rounded bg-brand-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-brand-300">
                          Default
                        </span>
                      )}
                    </button>
                  ))}
                </div>

                <div className="mt-1 border-t border-border/50 pt-1 flex items-center gap-1">
                  {activeView && (
                    <button
                      type="button"
                      onClick={() => {
                        setViewsOpen(false)
                        onQuickSaveView()
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary/15 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/25 transition-colors"
                    >
                      <Save className="h-3.5 w-3.5" /> Guardar
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setViewsOpen(false)
                      onOpenViewsModal()
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground transition-colors"
                  >
                    <FolderKanban className="h-3.5 w-3.5" /> Gestionar
                  </button>
                </div>
              </div>
            )}
          </div>
          {/* Switcher de modo: Mapa | Topología | Dividido (Dividido oculto en móvil muy pequeño) */}
          <div className="flex items-center rounded-lg bg-secondary/60 p-0.5">
            {MODE_OPTIONS.map((opt) => {
              const Icon = opt.icon
              const active = viewMode === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onViewModeChange(opt.id)}
                  className={`${opt.id === 'split' ? 'hidden sm:flex' : 'flex'} items-center gap-1.5 rounded-md px-2 sm:px-2.5 py-1 text-xs font-medium transition-all ${active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                    }`}
                  title={opt.label}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">{opt.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Centro (escritorio lg+): Buscador global + Filtros rápidos integrados */}
        <div className="pointer-events-auto hidden lg:flex flex-1 items-center gap-1.5 min-w-[260px] max-w-2xl rounded-xl border border-border/70 bg-card/90 px-2 py-1 shadow-xl backdrop-blur-md">
          {hasQuickFilters && (
            <button
              type="button"
              onClick={() =>
                onFiltersChange({
                  ...filters,
                  siteId: '',
                  routerId: '',
                  medium: hideMediumFilter ? defaultMedium : 'all',
                })
              }
              className="rounded-lg p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground transition-colors"
              title="Limpiar filtros"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Sitio / Torre */}
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <Building2 className="h-3.5 w-3.5 text-brand-400 shrink-0" />
            <select
              value={filters.siteId}
              onChange={(e) => onFiltersChange({ ...filters, siteId: e.target.value })}
              aria-label="Filtrar por Sitio o Torre"
              className="rounded-lg border border-border/60 bg-secondary/60 px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none cursor-pointer max-w-[140px]"
            >
              <option value="">Todos los sitios</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          {/* Router */}
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <RouterIcon className="h-3.5 w-3.5 text-blue-400 shrink-0" />
            <select
              value={filters.routerId}
              onChange={(e) => onFiltersChange({ ...filters, routerId: e.target.value })}
              aria-label="Filtrar por Router"
              className="rounded-lg border border-border/60 bg-secondary/60 px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none cursor-pointer max-w-[150px]"
            >
              <option value="">Todos los routers</option>
              {routers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>

          {/* Search */}
          <div ref={searchRef} className="relative flex-1 min-w-[140px]">
            <div className="flex items-center px-1.5 py-0.5">
              <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setSearchOpen(true)
                }}
                placeholder="Buscar equipo, AP, cliente o IP..."
                className="w-full bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {searchOpen && searchQuery.trim().length > 0 && renderSearchResults()}
          </div>
        </div>

        {/* Derecha: KPIs de salud + Alertas + Botones de acción */}
        <div className="pointer-events-auto ml-auto flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* KPIs compactos NOC */}
          <div className="hidden xl:flex items-center gap-2.5 rounded-xl border border-border/70 bg-card/90 px-3 py-1.5 text-xs shadow-xl backdrop-blur-md">
            <span className="flex items-center gap-1.5 text-emerald-400 font-semibold" title="Equipos en línea">
              <span className="status-dot online" /> {health.online}
            </span>
            {health.degraded > 0 && (
              <span className="flex items-center gap-1.5 text-amber-400 font-semibold" title="Equipos degradados">
                <span className="status-dot degraded" /> {health.degraded}
              </span>
            )}
            <span className="flex items-center gap-1.5 text-red-400 font-semibold" title="Equipos fuera de línea">
              <span className="status-dot offline" /> {health.offline}
            </span>
            <span className="h-3.5 w-px bg-border/60" />
            <span className="text-foreground">
              {filtered.clients.length} clientes
            </span>
          </div>

          {/* Botón buscar/filtrar en móvil y tablet (< lg) */}
          <button
            type="button"
            onClick={() => setMobileSearchOpen((v) => !v)}
            className={`relative flex lg:hidden items-center justify-center rounded-xl border p-2 text-xs shadow-xl backdrop-blur-md transition-colors ${mobileSearchOpen || hasQuickFilters
              ? 'border-primary/60 bg-primary/20 text-primary'
              : 'border-border/70 bg-card/95 text-foreground hover:bg-secondary/70'
              }`}
            title="Buscar y filtrar por sitio o router"
            aria-label="Buscar y filtrar"
          >
            <Search className="h-3.5 w-3.5" />
            {hasQuickFilters && (
              <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-primary" />
            )}
          </button>

          {/* Alertas clickeables */}
          {filtered.alerts.length > 0 && (
            <button
              type="button"
              onClick={onToggleAlerts}
              className={`flex items-center gap-1 sm:gap-1.5 rounded-xl border px-2 sm:px-2.5 py-1.5 text-xs font-semibold shadow-xl backdrop-blur-md transition-colors ${alertsOpen
                ? 'border-amber-500/50 bg-card/95 text-amber-300'
                : 'border-border/70 bg-card/95 text-foreground hover:text-amber-300'
                }`}
              title="Alertas activas de red"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{filtered.alerts.length}</span>
            </button>
          )}

          {/* Barra de acciones */}
          <div className="flex items-center gap-0.5 sm:gap-1 rounded-xl border border-border/70 bg-card/90 p-1 shadow-xl backdrop-blur-md">
            <button
              type="button"
              onClick={onToggleFilters}
              className={`relative flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-2.5 py-1.5 text-xs font-medium transition-colors ${filtersOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
                }`}
              title="Capas y visualización"
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Capas</span>
              {activeLayerCount > 0 && (
                <span className="rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">
                  {activeLayerCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onToggleEditing}
              className={`flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-2.5 py-1.5 text-xs font-medium transition-colors ${editing
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
                }`}
              title={editing ? 'Salir de modo edición' : 'Editar posiciones, APs y conexiones'}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{editing ? 'Guardar' : 'Editar'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenExportModal}
              className="hidden sm:flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground transition-colors"
              title="Exportar KMZ / PDF / PNG / SVG"
            >
              <Download className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={onEnterPresentation}
              className="hidden sm:flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground transition-colors"
              title="Modo Presentación / NOC (pantalla completa)"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={fetching}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground transition-colors disabled:opacity-50"
              title="Actualizar telemetría"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin text-primary' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Panel desplegable de búsqueda y filtros rápidos para móvil/tablet (< lg) */}
      {mobileSearchOpen && (
        <div
          ref={mobileSearchRef}
          className="pointer-events-auto lg:hidden rounded-xl border border-border/70 bg-card/95 p-2.5 shadow-2xl backdrop-blur-md space-y-2 animate-fade-in"
        >
          <div className="relative flex items-center rounded-lg border border-border/60 bg-secondary/50 px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setSearchOpen(true)
              }}
              placeholder="Buscar equipo, AP, cliente o IP..."
              className="w-full bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {searchOpen && searchQuery.trim().length > 0 && renderSearchResults()}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-secondary/50 px-2 py-1 text-xs text-muted-foreground min-w-0">
              <Building2 className="h-3.5 w-3.5 text-brand-400 shrink-0" />
              <select
                value={filters.siteId}
                onChange={(e) => onFiltersChange({ ...filters, siteId: e.target.value })}
                aria-label="Filtrar por Sitio o Torre"
                className="w-full bg-transparent text-xs text-foreground focus:outline-none cursor-pointer truncate"
              >
                <option value="">Todos los sitios</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-secondary/50 px-2 py-1 text-xs text-muted-foreground min-w-0">
              <RouterIcon className="h-3.5 w-3.5 text-blue-400 shrink-0" />
              <select
                value={filters.routerId}
                onChange={(e) => onFiltersChange({ ...filters, routerId: e.target.value })}
                aria-label="Filtrar por Router"
                className="w-full bg-transparent text-xs text-foreground focus:outline-none cursor-pointer truncate"
              >
                <option value="">Todos los routers</option>
                {routers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex items-center justify-between pt-0.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-2.5">
              <span className="flex items-center gap-1 text-emerald-400 font-semibold">
                <span className="status-dot online" /> {health.online}
              </span>
              {health.degraded > 0 && (
                <span className="flex items-center gap-1 text-amber-400 font-semibold">
                  <span className="status-dot degraded" /> {health.degraded}
                </span>
              )}
              <span className="flex items-center gap-1 text-red-400 font-semibold">
                <span className="status-dot offline" /> {health.offline}
              </span>
              <span className="text-foreground">· {filtered.clients.length} clientes</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen(false)
                  onOpenExportModal()
                }}
                className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                title="Exportar KMZ / PDF / PNG / SVG"
              >
                <Download className="h-3 w-3" /> Exportar
              </button>
              {hasQuickFilters && (
                <button
                  type="button"
                  onClick={() =>
                    onFiltersChange({
                      ...filters,
                      siteId: '',
                      routerId: '',
                      medium: hideMediumFilter ? defaultMedium : 'all',
                    })
                  }
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" /> Limpiar
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileSearchOpen(false)}
                className="rounded-md px-2 py-0.5 text-foreground hover:bg-secondary/70"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
