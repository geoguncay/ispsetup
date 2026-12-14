/**
 * FiltersPanel — Panel flotante izquierdo colapsable con capas visibles, visualización, mapa base y lienzo.
 */
import {
  ArrowDown,
  ArrowRight,
  Compass,
  Eye,
  EyeOff,
  LayoutGrid,
  Map as MapIcon,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
  X,
} from 'lucide-react'
import type {
  CanvasTheme,
  MapFiltersState,
  MapStyle,
  ViewMode,
} from '../types'
import { DEFAULT_FILTERS } from '../types'

interface Props {
  open: boolean
  onClose: () => void
  filters: MapFiltersState
  onChange: (next: MapFiltersState) => void
  mapStyle: MapStyle
  onMapStyleChange: (s: MapStyle) => void
  canvasTheme: CanvasTheme
  onCanvasThemeChange: (t: CanvasTheme) => void
  viewMode: ViewMode
  counts: {
    load_balancers: number
    routers: number
    aps: number
    ptp: number
    clients: number
    links: number
  }
  onAutoLayout: () => void
  hasCustomPositions: boolean
}

const MAP_STYLES: { id: MapStyle; label: string }[] = [
  { id: 'streets', label: 'OpenStreetMap' },
  { id: 'dark', label: 'Oscuro NOC' },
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
  canvasTheme,
  onCanvasThemeChange,
  viewMode,
  counts,
  onAutoLayout,
  hasCustomPositions,
}: Props) {
  if (!open) return null

  const toggleLayer = (key: keyof MapFiltersState['layers']) => {
    onChange({
      ...filters,
      layers: { ...filters.layers, [key]: !filters.layers[key] },
    })
  }

  const layerItems: { key: keyof MapFiltersState['layers']; label: string; color: string; count: number }[] = [
    { key: 'load_balancers', label: 'Balanceadores', color: 'bg-violet-400', count: counts.load_balancers },
    { key: 'routers', label: 'Routers', color: 'bg-blue-400', count: counts.routers },
    { key: 'aps', label: 'APs Sectoriales', color: 'bg-orange-400', count: counts.aps },
    { key: 'ptp', label: 'Enlaces PtP / Estaciones', color: 'bg-teal-400', count: counts.ptp },
    { key: 'clients', label: 'Clientes', color: 'bg-emerald-400', count: counts.clients },
    { key: 'links', label: 'Conexiones / Enlaces', color: 'bg-cyan-400', count: counts.links },
  ]

  return (
    <aside className="absolute left-3 top-[68px] bottom-3 z-[550] w-72 overflow-y-auto rounded-xl border border-border/70 bg-card/95 p-4 shadow-2xl backdrop-blur-md space-y-5 animate-fade-in">
      <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Capas y Visualización</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              onChange({
                ...filters,
                layers: { ...DEFAULT_FILTERS.layers },
                showSectors: DEFAULT_FILTERS.showSectors,
                showLabels: DEFAULT_FILTERS.showLabels,
                showTraffic: DEFAULT_FILTERS.showTraffic,
                layoutDirection: DEFAULT_FILTERS.layoutDirection,
              })
            }
            className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            title="Restablecer capas y visualización"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Capas visibles */}
      <div className="space-y-2">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Capas visibles</label>
        <div className="space-y-1">
          {layerItems.map((item) => {
            const on = filters.layers[item.key]
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => toggleLayer(item.key)}
                className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                  on
                    ? 'border-border/70 bg-secondary/50 text-foreground'
                    : 'border-transparent bg-transparent text-muted-foreground/60 hover:bg-secondary/30'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${on ? item.color : 'bg-slate-600'}`} />
                  <span>{item.label}</span>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-muted-foreground">{item.count}</span>
                  {on ? <Eye className="h-3 w-3 text-brand-400" /> : <EyeOff className="h-3 w-3" />}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Opciones visuales */}
      <div className="space-y-2">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Visualización</label>
        <div className="space-y-1.5 text-xs">
          <label className="flex items-center justify-between rounded-lg bg-secondary/30 px-2.5 py-1.5 cursor-pointer">
            <span className="flex items-center gap-2 text-foreground">
              <Compass className="h-3.5 w-3.5 text-orange-400" />
              Conos de cobertura (AP)
            </span>
            <input
              type="checkbox"
              checked={filters.showSectors}
              onChange={(e) => onChange({ ...filters, showSectors: e.target.checked })}
              className="accent-primary cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between rounded-lg bg-secondary/30 px-2.5 py-1.5 cursor-pointer">
            <span className="text-foreground">Etiquetas en enlaces</span>
            <input
              type="checkbox"
              checked={filters.showLabels}
              onChange={(e) => onChange({ ...filters, showLabels: e.target.checked })}
              className="accent-primary cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between rounded-lg bg-secondary/30 px-2.5 py-1.5 cursor-pointer">
            <span className="text-foreground">Animar tráfico activo</span>
            <input
              type="checkbox"
              checked={filters.showTraffic}
              onChange={(e) => onChange({ ...filters, showTraffic: e.target.checked })}
              className="accent-primary cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Estilo de mapa base */}
      {(viewMode === 'map' || viewMode === 'split') && (
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <MapIcon className="h-3.5 w-3.5" /> Mapa base
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            {MAP_STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => onMapStyleChange(st.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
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

          <div className="pt-1 space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Tema del lienzo
            </label>
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-secondary/60 p-1">
              {(
                [
                  { id: 'dark', label: 'Oscuro', icon: Moon },
                  { id: 'light', label: 'Claro', icon: Sun },
                  { id: 'system', label: 'Sistema', icon: Monitor },
                ] as const
              ).map((t) => {
                const Icon = t.icon
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onCanvasThemeChange(t.id)}
                    className={`flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium transition-colors ${
                      canvasTheme === t.id
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Icon className="h-3 w-3" /> {t.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
