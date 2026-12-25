/**
 * FiltersPanel — Panel flotante colapsable con tema, mapa base, lienzo,
 * visualización contextual y capas visibles con control individual por dispositivo.
 */
import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  LayoutGrid,
  Map as MapIcon,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import type { MapFiltersState, MapStyle, ViewMode } from '../types'
import { DEFAULT_FILTERS, statusHex } from '../types'
import type { DeviceLayerKey, LayerDeviceEntry } from '../utils/mapHelpers'

interface Props {
  open: boolean
  onClose: () => void
  filters: MapFiltersState
  onChange: (next: MapFiltersState) => void
  mapStyle: MapStyle
  onMapStyleChange: (s: MapStyle) => void
  viewMode: ViewMode
  counts: {
    load_balancers: number
    routers: number
    aps: number
    ptp: number
    clients: number
    links: number
  }
  layerDevices: Record<DeviceLayerKey, LayerDeviceEntry[]>
  onAutoLayout: () => void
  hasCustomPositions: boolean
}

const MAP_STYLES: { id: MapStyle; label: string }[] = [
  { id: 'streets', label: 'OpenStreetMap' },
  { id: 'satellite', label: 'Satélite' },
  { id: 'topo', label: 'Relieve' },
]

export function FiltersPanel({
  open,
  onClose,
  filters,
  onChange,
  mapStyle,
  onMapStyleChange,
  viewMode,
  counts,
  layerDevices,
  onAutoLayout,
  hasCustomPositions,
}: Props) {
  const [expandedLayers, setExpandedLayers] = useState<Partial<Record<DeviceLayerKey, boolean>>>({})
  const [layerSearch, setLayerSearch] = useState<Partial<Record<DeviceLayerKey, string>>>({})
  const [minimized, setMinimized] = useState(false)
  if (!open && minimized) {
    setMinimized(false)
  }

  const hiddenSet = useMemo(() => new Set(filters.hiddenNodes ?? []), [filters.hiddenNodes])

  if (!open) return null

  const toggleExpand = (key: DeviceLayerKey) => {
    setExpandedLayers((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const toggleLayer = (key: keyof MapFiltersState['layers']) => {
    const currentlyOn = filters.layers[key]
    if (!currentlyOn && key !== 'links') {
      const deviceKeys = new Set(layerDevices[key].map((d) => d.key))
      onChange({
        ...filters,
        layers: { ...filters.layers, [key]: true },
        hiddenNodes: (filters.hiddenNodes ?? []).filter((k) => !deviceKeys.has(k)),
      })
      return
    }
    onChange({
      ...filters,
      layers: { ...filters.layers, [key]: !currentlyOn },
    })
  }

  const toggleDevice = (layerKey: DeviceLayerKey, nodeKey: string) => {
    const layerOn = filters.layers[layerKey]
    const nextHidden = new Set(filters.hiddenNodes ?? [])

    if (!layerOn) {
      for (const d of layerDevices[layerKey]) {
        if (d.key !== nodeKey) nextHidden.add(d.key)
      }
      nextHidden.delete(nodeKey)
      onChange({
        ...filters,
        layers: { ...filters.layers, [layerKey]: true },
        hiddenNodes: Array.from(nextHidden),
      })
      return
    }

    if (nextHidden.has(nodeKey)) nextHidden.delete(nodeKey)
    else nextHidden.add(nodeKey)

    onChange({
      ...filters,
      hiddenNodes: Array.from(nextHidden),
    })
  }

  const setAllInLayer = (layerKey: DeviceLayerKey, visible: boolean) => {
    const nextHidden = new Set(filters.hiddenNodes ?? [])
    if (visible) {
      for (const d of layerDevices[layerKey]) nextHidden.delete(d.key)
      onChange({
        ...filters,
        layers: { ...filters.layers, [layerKey]: true },
        hiddenNodes: Array.from(nextHidden),
      })
    } else {
      for (const d of layerDevices[layerKey]) nextHidden.add(d.key)
      onChange({
        ...filters,
        hiddenNodes: Array.from(nextHidden),
      })
    }
  }

  const deviceLayerItems: { key: DeviceLayerKey; label: string; color: string; count: number }[] = [
    { key: 'load_balancers', label: 'Balanceadores', color: 'bg-violet-400', count: counts.load_balancers },
    { key: 'routers', label: 'Routers', color: 'bg-blue-400', count: counts.routers },
    { key: 'aps', label: 'APs Sectoriales', color: 'bg-orange-400', count: counts.aps },
    { key: 'ptp', label: 'Enlaces PtP / Estaciones', color: 'bg-teal-400', count: counts.ptp },
    { key: 'clients', label: 'Clientes', color: 'bg-emerald-400', count: counts.clients },
  ]

  const linksOn = filters.layers.links
  const showSectorsOption = (viewMode === 'map' || viewMode === 'split') && filters.medium !== 'fiber'
  // Disponible en todas las vistas: mapa, topología y dividido
  const showTrafficOption = true

  return (
    <aside
      className={`absolute inset-x-2 bottom-2 top-auto z-[550] max-h-[68dvh] overflow-y-auto rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-md animate-fade-in md:inset-x-auto md:left-auto md:right-3 md:top-[68px] md:bottom-3 md:max-h-none md:w-80 lg:w-96 md:rounded-xl md:p-4 md:space-y-5 ${
        minimized ? 'px-3.5 py-2.5' : 'p-3.5 sm:p-4 space-y-4 sm:space-y-5'
      }`}
    >
      <button
        type="button"
        onClick={() => setMinimized((v) => !v)}
        className="mx-auto -mt-1 mb-1 block h-1 w-10 rounded-full bg-border/80 md:hidden"
        aria-label={minimized ? 'Expandir capas y visualización' : 'Minimizar capas y visualización'}
      />
      <div
        className={`flex items-center justify-between md:border-b md:border-border/50 md:pb-2.5 ${
          minimized ? '' : 'border-b border-border/50 pb-2.5'
        }`}
      >
        <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Capas y Visualización</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              onChange({
                ...filters,
                layers: { ...DEFAULT_FILTERS.layers },
                showSectors: DEFAULT_FILTERS.showSectors,
                sectorOpacity: DEFAULT_FILTERS.sectorOpacity,
                sectorInvertPalette: DEFAULT_FILTERS.sectorInvertPalette,
                showTraffic: DEFAULT_FILTERS.showTraffic,
                layoutDirection: DEFAULT_FILTERS.layoutDirection,
                hiddenNodes: [],
              })
            }
            className={`rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground ${
              minimized ? 'hidden md:inline-flex' : ''
            }`}
            title="Restablecer capas y visualización"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground md:hidden"
            title={minimized ? 'Expandir capas y visualización' : 'Minimizar capas y visualización'}
            aria-label={minimized ? 'Expandir capas y visualización' : 'Minimizar capas y visualización'}
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${minimized ? 'rotate-180' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            aria-label="Cerrar capas y visualización"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className={minimized ? 'hidden md:block space-y-4 sm:space-y-5' : 'space-y-4 sm:space-y-5'}>
      {/* Estilo de mapa base */}
      {(viewMode === 'map' || viewMode === 'split') && (
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <MapIcon className="h-3.5 w-3.5" /> Mapa base
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            {MAP_STYLES.map((st, idx) => (
              <button
                key={st.id}
                type="button"
                onClick={() => onMapStyleChange(st.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  idx === 0 ? 'col-span-2' : ''
                } ${
                  mapStyle === st.id
                    ? 'border-primary/60 bg-primary/15 text-primary'
                    : 'border-border/50 bg-secondary/30 text-muted-foreground hover:text-foreground'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Opciones de lienzo de topología */}
      {(viewMode === 'topology' || viewMode === 'split') && (
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <LayoutGrid className="h-3.5 w-3.5" /> Distribución del lienzo
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onChange({ ...filters, layoutDirection: 'TB' })}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                filters.layoutDirection === 'TB'
                  ? 'border-primary/60 bg-primary/15 text-primary'
                  : 'border-border/50 bg-secondary/30 text-muted-foreground hover:text-foreground'
              }`}
            >
              <ArrowDown className="h-3.5 w-3.5" /> Vertical
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...filters, layoutDirection: 'LR' })}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                filters.layoutDirection === 'LR'
                  ? 'border-primary/60 bg-primary/15 text-primary'
                  : 'border-border/50 bg-secondary/30 text-muted-foreground hover:text-foreground'
              }`}
            >
              <ArrowRight className="h-3.5 w-3.5" /> Horizontal
            </button>
          </div>
          <button
            type="button"
            onClick={onAutoLayout}
            className="btn-secondary w-full justify-center py-1.5 text-xs"
            title={hasCustomPositions ? 'Recalcular posiciones automáticas' : 'Organizar jerárquicamente'}
          >
            <LayoutGrid className="h-3.5 w-3.5" /> Auto-organizar lienzo
          </button>
        </div>
      )}

      {/* Opciones visuales (según vista activa: Mapa vs Topología) */}
      {(showSectorsOption || showTrafficOption) && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Visualización</label>
          <div className="space-y-1.5 text-xs">
            {showTrafficOption && (
              <label className="flex items-center justify-between rounded-lg bg-secondary/30 px-2.5 py-1.5 cursor-pointer">
                <span className="text-foreground">Animar tráfico activo</span>
                <input
                  type="checkbox"
                  checked={filters.showTraffic}
                  onChange={(e) => onChange({ ...filters, showTraffic: e.target.checked })}
                  className="accent-primary cursor-pointer"
                />
              </label>
            )}            
            {showSectorsOption && (
              <div className="rounded-lg bg-secondary/30 p-2.5 space-y-2.5">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-foreground">Conos de cobertura</span>
                  <input
                    type="checkbox"
                    checked={filters.showSectors}
                    onChange={(e) => onChange({ ...filters, showSectors: e.target.checked })}
                    className="accent-primary cursor-pointer"
                  />
                </label>
                {filters.showSectors && (
                  <div className="space-y-2 border-t border-border/50 pt-2">
                    <div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground mb-1">
                        <span>Opacidad de conos</span>
                        <span className="font-mono text-foreground">
                          {Math.round((filters.sectorOpacity ?? 0.56) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        step={5}
                        value={Math.round((filters.sectorOpacity ?? 0.56) * 100)}
                        onChange={(e) =>
                          onChange({
                            ...filters,
                            sectorOpacity: Math.max(0.1, Math.min(1, Number(e.target.value) / 100)),
                          })
                        }
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                        <span>Weak</span>
                        <span
                          className="inline-block h-1.5 w-14 rounded-full"
                          style={{
                            background: filters.sectorInvertPalette
                              ? 'linear-gradient(90deg, #991b1b 0%, #c2410c 24%, #ca8a04 48%, #22c55e 75%, #22d3ee 100%)'
                              : 'linear-gradient(90deg, #22d3ee 0%, #22c55e 28%, #ca8a04 56%, #c2410c 80%, #991b1b 100%)',
                          }}
                        />
                        <span>Strong</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onChange({ ...filters, sectorInvertPalette: !filters.sectorInvertPalette })
                        }
                        className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                          filters.sectorInvertPalette
                            ? 'border-primary/60 bg-primary/15 text-primary'
                            : 'border-border/60 bg-background/60 text-muted-foreground hover:text-foreground'
                        }`}
                        title="Invertir escala de colores Weak ↔ Strong"
                      >
                        <ArrowLeftRight className="h-3 w-3" /> Invertir
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

          </div>
        </div>
      )}

      {/* Capas visibles (expandibles por dispositivo) */}
      <div className="space-y-2">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Capas visibles</label>
        <div className="space-y-1">
          {deviceLayerItems.map((item) => {
            const on = filters.layers[item.key]
            const devices = layerDevices[item.key]
            const visibleCount = on ? devices.filter((d) => !hiddenSet.has(d.key)).length : 0
            const hasPartialHidden = on && devices.length > 0 && visibleCount < devices.length
            const expanded = Boolean(expandedLayers[item.key]) && devices.length > 0
            const query = (layerSearch[item.key] ?? '').trim().toLowerCase()
            const filteredDevices = query
              ? devices.filter(
                  (d) =>
                    d.name.toLowerCase().includes(query) ||
                    (d.sub && d.sub.toLowerCase().includes(query)),
                )
              : devices

            return (
              <div key={item.key} className="space-y-1">
                <div
                  className={`flex w-full items-center justify-between rounded-lg border px-2 py-1.5 text-xs transition-colors ${
                    on && visibleCount > 0
                      ? 'border-border/70 bg-secondary/50 text-foreground'
                      : on
                        ? 'border-border/50 bg-secondary/30 text-muted-foreground'
                        : 'border-transparent bg-transparent text-muted-foreground/60 hover:bg-secondary/30'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => (devices.length > 0 ? toggleExpand(item.key) : toggleLayer(item.key))}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={devices.length > 0 ? 'Desplegar dispositivos de esta capa' : undefined}
                  >
                    {devices.length > 0 ? (
                      expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )
                    ) : (
                      <span className="w-3.5 shrink-0" />
                    )}
                    <span className={`h-2 w-2 shrink-0 rounded-full ${on && visibleCount > 0 ? item.color : 'bg-slate-600'}`} />
                    <span className="truncate">{item.label}</span>
                  </button>

                  <div className="flex items-center gap-1.5 pl-1 shrink-0">
                    <span
                      className={`font-mono text-[10px] ${
                        hasPartialHidden ? 'text-amber-300 font-semibold' : 'text-muted-foreground'
                      }`}
                    >
                      {hasPartialHidden ? `${visibleCount}/${devices.length}` : item.count}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleLayer(item.key)}
                      className="rounded p-0.5 hover:bg-secondary/80 transition-colors"
                      title={on ? `Ocultar todos (${item.label})` : `Mostrar todos (${item.label})`}
                    >
                      {on && (devices.length === 0 || visibleCount > 0) ? (
                        <Eye className="h-3.5 w-3.5 text-brand-400" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="ml-2.5 border-l border-border/60 pl-2 py-1 space-y-1">
                    {devices.length > 1 && (
                      <div className="flex items-center justify-between gap-1 px-1 pb-0.5 text-[10px]">
                        <span className="text-muted-foreground">
                          {visibleCount} de {devices.length} visibles
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setAllInLayer(item.key, true)}
                            className="text-brand-400 hover:underline"
                          >
                            Todos
                          </button>
                          <span className="text-border">·</span>
                          <button
                            type="button"
                            onClick={() => setAllInLayer(item.key, false)}
                            className="text-muted-foreground hover:text-foreground hover:underline"
                          >
                            Ninguno
                          </button>
                        </div>
                      </div>
                    )}

                    {devices.length > 6 && (
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                        <input
                          type="text"
                          value={layerSearch[item.key] ?? ''}
                          onChange={(e) =>
                            setLayerSearch((prev) => ({ ...prev, [item.key]: e.target.value }))
                          }
                          placeholder={`Filtrar ${item.label.toLowerCase()}...`}
                          className="w-full rounded-md border border-border/60 bg-background/60 py-1 pl-6 pr-2 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
                        />
                      </div>
                    )}

                    <div className="max-h-48 overflow-y-auto space-y-0.5 pr-0.5">
                      {filteredDevices.length === 0 ? (
                        <p className="px-2 py-1.5 text-[11px] text-muted-foreground">Sin coincidencias.</p>
                      ) : (
                        filteredDevices.map((dev) => {
                          const devVisible = on && !hiddenSet.has(dev.key)
                          const dotColor = dev.status ? statusHex(dev.status) : undefined
                          return (
                            <button
                              key={dev.key}
                              type="button"
                              onClick={() => toggleDevice(item.key, dev.key)}
                              className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] transition-colors ${
                                devVisible
                                  ? 'bg-secondary/35 text-foreground hover:bg-secondary/65'
                                  : 'text-muted-foreground/55 hover:bg-secondary/25 hover:text-muted-foreground'
                              }`}
                              title={devVisible ? `Ocultar ${dev.name}` : `Mostrar ${dev.name}`}
                            >
                              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: devVisible ? dotColor ?? '#94a3b8' : '#475569',
                                  }}
                                />
                                <span className="truncate font-medium">{dev.name}</span>
                              </span>
                              {devVisible ? (
                                <Eye className="h-3 w-3 shrink-0 text-brand-400" />
                              ) : (
                                <EyeOff className="h-3 w-3 shrink-0" />
                              )}
                            </button>
                          )
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {/* Conexiones / Enlaces */}
          <button
            type="button"
            onClick={() => toggleLayer('links')}
            className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
              linksOn
                ? 'border-border/70 bg-secondary/50 text-foreground'
                : 'border-transparent bg-transparent text-muted-foreground/60 hover:bg-secondary/30'
            }`}
          >
            <span className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${linksOn ? 'bg-cyan-400' : 'bg-slate-600'}`} />
              <span>Conexiones / Enlaces</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="font-mono text-[10px] text-muted-foreground">{counts.links}</span>
              {linksOn ? <Eye className="h-3.5 w-3.5 text-brand-400" /> : <EyeOff className="h-3.5 w-3.5" />}
            </span>
          </button>
        </div>
      </div>
      </div>
    </aside>
  )
}
