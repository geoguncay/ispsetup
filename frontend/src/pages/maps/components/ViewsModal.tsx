/**
 * ViewsModal — Gestor de vistas y presentaciones guardadas (por zona, torre, proyecto o red completa).
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, Check, Plus, Star, Trash2, X } from 'lucide-react'
import {
  makeNodeKey,
  type MapFiltersState,
  type MapStyle,
  type MapViewItem,
  type TopologySnapshot,
  type ViewMode,
} from '../types'
import type { MapViewPayload } from '../hooks/useMapViews'
import { extractApiError } from '../utils/mapHelpers'

interface Props {
  open: boolean
  onClose: () => void
  views: MapViewItem[]
  activeView: MapViewItem | null
  snapshot: TopologySnapshot | undefined
  currentMode: ViewMode
  currentMapStyle: MapStyle
  currentFilters: MapFiltersState
  currentPositions: Record<string, { x: number; y: number }>
  saving: boolean
  onLoadView: (view: MapViewItem) => void
  onCreateView: (payload: MapViewPayload) => Promise<void>
  onUpdateView: (id: string, payload: Partial<MapViewPayload>) => Promise<void>
  onDeleteView: (id: string) => Promise<void>
}

export function ViewsModal({
  open,
  onClose,
  views,
  activeView,
  snapshot,
  currentMode,
  currentMapStyle,
  currentFilters,
  currentPositions,
  saving,
  onLoadView,
  onCreateView,
  onUpdateView,
  onDeleteView,
}: Props) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isDefault, setIsDefault] = useState(false)
  const [curatedOnly, setCuratedOnly] = useState(false)
  const [selectedNodes, setSelectedNodes] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)

  if (!open) return null

  const toggleNode = (key: string) => {
    setSelectedNodes((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setError(null)
    try {
      await onCreateView({
        name: name.trim(),
        description: description.trim() || null,
        is_default: isDefault,
        view_mode: currentMode,
        map_style: currentMapStyle,
        filters: currentFilters,
        node_positions: Object.keys(currentPositions).length > 0 ? currentPositions : null,
        included_nodes: curatedOnly && selectedNodes.size > 0 ? Array.from(selectedNodes) : null,
      })
      setName('')
      setDescription('')
      setIsDefault(false)
      setCuratedOnly(false)
      setSelectedNodes(new Set())
    } catch (err) {
      setError(extractApiError(err, 'No se pudo guardar la vista'))
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="glass-card w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-fade-in">
        <div className="flex items-center justify-between border-b border-border p-5">
          <div className="flex items-center gap-2">
            <Bookmark className="h-5 w-5 text-brand-400" />
            <div>
              <h2 className="text-base font-semibold text-foreground">Vistas y Presentaciones</h2>
              <p className="text-xs text-muted-foreground">
                Guarda diseños del lienzo, filtros, estilo de mapa y subconjuntos de equipos por torre o proyecto.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Crear nueva vista / presentación */}
          <form onSubmit={handleCreate} className="rounded-xl border border-border/70 bg-secondary/20 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand-300">
              <Plus className="h-3.5 w-3.5" /> Guardar vista o presentación actual
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Nombre *</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ej. Presentación Torre Norte"
                  className="input-field py-1.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Descripción</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Opcional: propósito o zona"
                  className="input-field py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2 cursor-pointer text-foreground">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="accent-primary"
                />
                Establecer como vista predeterminada
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-foreground">
                <input
                  type="checkbox"
                  checked={curatedOnly}
                  onChange={(e) => setCuratedOnly(e.target.checked)}
                  className="accent-primary"
                />
                Elegir equipos específicos para esta presentación
              </label>
            </div>

            {curatedOnly && snapshot && (
              <div className="rounded-lg border border-border/60 bg-background/60 p-3 space-y-2 max-h-44 overflow-y-auto">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Selecciona los equipos a incluir ({selectedNodes.size} seleccionados)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {snapshot.load_balancers.map((lb) => {
                    const k = makeNodeKey('load_balancer', lb.id)
                    const on = selectedNodes.has(k)
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => toggleNode(k)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                          on
                            ? 'border-violet-400 bg-violet-500/20 text-violet-200'
                            : 'border-border/60 bg-secondary/40 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        LB · {lb.name}
                      </button>
                    )
                  })}
                  {snapshot.routers.map((r) => {
                    const k = makeNodeKey('router', r.id)
                    const on = selectedNodes.has(k)
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => toggleNode(k)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                          on
                            ? 'border-blue-400 bg-blue-500/20 text-blue-200'
                            : 'border-border/60 bg-secondary/40 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        R · {r.name}
                      </button>
                    )
                  })}
                  {snapshot.access_points.map((a) => {
                    const k = makeNodeKey('ap', a.id)
                    const on = selectedNodes.has(k)
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => toggleNode(k)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                          on
                            ? 'border-orange-400 bg-orange-500/20 text-orange-200'
                            : 'border-border/60 bg-secondary/40 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        AP · {a.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {error && <p className="text-xs text-red-400">{error}</p>}

            <div className="flex justify-end">
              <button type="submit" disabled={saving || !name.trim()} className="btn-primary py-1.5 px-4 text-xs">
                {saving ? 'Guardando...' : 'Guardar nueva vista'}
              </button>
            </div>
          </form>

          {/* Listado de vistas guardadas */}
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Vistas guardadas ({views.length})
            </div>
            {views.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
                Todavía no hay vistas guardadas. Crea la primera arriba para recordar el diseño de tu lienzo o armar presentaciones.
              </p>
            ) : (
              <div className="space-y-2">
                {views.map((v) => {
                  const isCurrent = activeView?.id === v.id
                  return (
                    <div
                      key={v.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition-colors ${
                        isCurrent ? 'border-primary/60 bg-primary/10' : 'border-border/60 bg-secondary/20'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-foreground truncate">{v.name}</span>
                          {v.is_default && (
                            <span className="rounded bg-brand-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-brand-300">
                              Predeterminada
                            </span>
                          )}
                          <span className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                            {v.view_mode}
                          </span>
                          {v.included_nodes && v.included_nodes.length > 0 && (
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
                              {v.included_nodes.length} equipos
                            </span>
                          )}
                        </div>
                        {v.description && <p className="text-xs text-muted-foreground mt-0.5 truncate">{v.description}</p>}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onLoadView(v)
                            onClose()
                          }}
                          className="btn-secondary py-1 px-2.5 text-xs"
                        >
                          <Check className="h-3.5 w-3.5" /> Abrir
                        </button>
                        {!v.is_default && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => onUpdateView(v.id, { is_default: true })}
                            className="rounded-lg border border-border/60 p-1.5 text-muted-foreground hover:bg-secondary hover:text-amber-300"
                            title="Marcar como vista predeterminada"
                          >
                            <Star className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => {
                            if (window.confirm(`¿Eliminar la vista "${v.name}"?`)) onDeleteView(v.id)
                          }}
                          className="rounded-lg border border-red-500/30 p-1.5 text-red-400 hover:bg-red-500/15"
                          title="Eliminar vista"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
