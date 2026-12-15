/**
 * GeoMapControls — Controles flotantes del mapa geográfico (banner de reubicación,
 * leyenda RF Weak→Strong, Zoom/Focus y leyenda de estados/enlaces).
 */
import { ArrowLeftRight, Crosshair, Minus, Monitor, Moon, Plus, Sun } from 'lucide-react'
import { statusHex, type CanvasTheme, type NodeType } from '../types'

export interface MovingNodeTarget {
  type: NodeType
  id: string
  name: string
}

interface Props {
  mapTheme: CanvasTheme
  onMapThemeChange: (t: CanvasTheme) => void
  isLight: boolean
  presentation: boolean
  movingNode: MovingNodeTarget | null
  showRfLegend: boolean
  invertRfPalette?: boolean
  onToggleInvertRfPalette?: () => void
  onCancelMoving: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onFocusAll: () => void
}

const THEME_OPTIONS = [
  { id: 'dark', label: 'Oscuro', icon: Moon },
  { id: 'light', label: 'Claro', icon: Sun },
  { id: 'system', label: 'Sistema', icon: Monitor },
] as const

export function GeoMapControls({
  mapTheme,
  onMapThemeChange,
  isLight,
  presentation,
  movingNode,
  showRfLegend,
  invertRfPalette = false,
  onToggleInvertRfPalette,
  onCancelMoving,
  onZoomIn,
  onZoomOut,
  onFocusAll,
}: Props) {
  return (
    <>
      {/* Banner de reubicación rápida de un nodo seleccionado */}
      {movingNode && !presentation && (
        <div className="absolute bottom-3 sm:bottom-4 left-1/2 z-[560] -translate-x-1/2 flex flex-wrap items-center justify-center gap-2 sm:gap-3 w-[calc(100%-1.5rem)] sm:w-auto max-w-lg rounded-2xl sm:rounded-full border border-sky-400/60 bg-slate-950/95 px-3.5 sm:px-4 py-2 text-center sm:text-left text-xs font-medium text-sky-100 shadow-2xl backdrop-blur-md">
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

      {/* Leyenda interactiva Weak → Strong (con inversión rápida de escala) */}
      {showRfLegend && (
        <div
          className={`absolute top-[60px] right-2.5 sm:top-[68px] sm:right-3 z-[460] flex items-center gap-2 rounded-lg border px-2.5 sm:px-3 py-1.5 text-[10px] font-medium shadow-lg backdrop-blur-md ${
            isLight
              ? 'border-slate-300 bg-white/95 text-slate-700'
              : 'border-border/70 bg-card/90 text-foreground'
          }`}
        >
          <span className={isLight ? 'text-slate-500' : 'text-muted-foreground'}>Weak</span>
          <div
            className="h-1.5 w-20 sm:w-24 rounded-full"
            style={{
              background: invertRfPalette
                ? 'linear-gradient(90deg, #991b1b 0%, #c2410c 24%, #ca8a04 48%, #22c55e 75%, #22d3ee 100%)'
                : 'linear-gradient(90deg, #22d3ee 0%, #22c55e 28%, #ca8a04 56%, #c2410c 80%, #991b1b 100%)',
            }}
          />
          <span className={isLight ? 'text-slate-500' : 'text-muted-foreground'}>Strong</span>
          {onToggleInvertRfPalette && (
            <button
              type="button"
              onClick={onToggleInvertRfPalette}
              className={`ml-0.5 rounded p-0.5 transition-colors ${
                invertRfPalette
                  ? 'bg-primary/20 text-primary'
                  : isLight
                    ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                    : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground'
              }`}
              title="Invertir escala de colores Weak ↔ Strong"
              aria-label="Invertir Weak y Strong"
            >
              <ArrowLeftRight className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* Controles flotantes Zoom In, Zoom Out y Focus */}
      {!presentation && (
        <div
          className={`absolute bottom-3 left-2.5 sm:left-3 lg:bottom-12 z-[470] flex flex-col overflow-hidden rounded-xl border shadow-xl backdrop-blur-md ${
            isLight ? 'border-slate-300 bg-white/95' : 'border-border/70 bg-card/90'
          }`}
        >
          <button
            type="button"
            onClick={onZoomIn}
            className={`flex h-8 w-8 items-center justify-center border-b transition-colors ${
              isLight
                ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                : 'border-border/60 text-foreground hover:bg-secondary/80'
            }`}
            title="Acercar (Zoom in)"
            aria-label="Acercar"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onZoomOut}
            className={`flex h-8 w-8 items-center justify-center border-b transition-colors ${
              isLight
                ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                : 'border-border/60 text-foreground hover:bg-secondary/80'
            }`}
            title="Alejar (Zoom out)"
            aria-label="Alejar"
          >
            <Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onFocusAll}
            className={`flex h-8 w-8 items-center justify-center transition-colors ${
              isLight
                ? 'text-blue-600 hover:bg-slate-100 hover:text-blue-700'
                : 'text-brand-400 hover:bg-secondary/80 hover:text-brand-300'
            }`}
            title="Focus: encuadrar todos los elementos"
            aria-label="Encuadrar todos los elementos"
          >
            <Crosshair className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Selector rápido de tema del mapa: Oscuro | Claro | Sistema (mismo estilo que el lienzo de topología) */}
      {!presentation && (
        <div
          className={`absolute bottom-3 left-14 lg:bottom-12 z-[470] flex items-center rounded-lg border p-0.5 shadow-lg backdrop-blur-md ${
            isLight ? 'border-slate-300 bg-white/95' : 'border-border/70 bg-card/90'
          }`}
          title="Tema del mapa"
        >
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon
            const active = mapTheme === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onMapThemeChange(opt.id)}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : isLight
                      ? 'text-slate-600 hover:text-slate-900'
                      : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3 w-3" />
                <span className="hidden md:inline">{opt.label}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Leyenda discreta inferior-izquierda */}
      {!presentation && (
        <div
          className={`pointer-events-none absolute bottom-3 left-3 z-[450] hidden lg:flex items-center gap-3 rounded-lg border px-3 py-1.5 text-[10px] backdrop-blur-md ${
            isLight
              ? 'border-slate-300 bg-white/95 text-slate-600 shadow-sm'
              : 'border-border/60 bg-card/85 text-muted-foreground'
          }`}
        >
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
    </>
  )
}
