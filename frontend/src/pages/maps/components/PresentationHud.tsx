/**
 * PresentationHud — Interfaz limpia a pantalla completa para salas NOC y presentaciones ejecutivas.
 */
import { useEffect, useState } from 'react'
import { Columns2, Map as MapIcon, Minimize2, Network } from 'lucide-react'
import type { MapViewItem, ViewMode } from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'

interface Props {
  companyName: string
  activeView: MapViewItem | null
  views: MapViewItem[]
  viewMode: ViewMode
  filtered: FilteredTopology
  generatedAt?: string
  onSelectView: (v: MapViewItem | null) => void
  onViewModeChange: (m: ViewMode) => void
  onExit: () => void
}

export function PresentationHud({
  companyName,
  activeView,
  views,
  viewMode,
  filtered,
  generatedAt,
  onSelectView,
  onViewModeChange,
  onExit,
}: Props) {
  const [clock, setClock] = useState(() => new Date())

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  const infra = [
    ...filtered.loadBalancers.map((x) => x.status),
    ...filtered.routers.map((x) => x.status),
    ...filtered.accessPoints.map((x) => x.status),
  ]
  const online = infra.filter((s) => s === 'online').length
  const degraded = infra.filter((s) => s === 'degraded' || s === 'tunnel_down').length
  const offline = infra.filter((s) => s === 'offline').length

  return (
    <div className="pointer-events-none absolute top-4 left-4 right-4 z-[700] flex flex-wrap items-center justify-between gap-3">
      {/* Título NOC + reloj en vivo */}
      <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-border/60 bg-background/85 px-4 py-2 shadow-2xl backdrop-blur-md">
        <span className="status-dot online" />
        <div>
          <div className="text-sm font-bold text-foreground leading-tight">
            {activeView ? activeView.name : `${companyName} · NOC`}
          </div>
          <div className="text-[10px] font-mono text-muted-foreground">
            {clock.toLocaleTimeString()} · {filtered.routers.length} routers · {filtered.accessPoints.length} radios · {filtered.clients.length} clientes
            {generatedAt ? ` · Sync ${new Date(generatedAt).toLocaleTimeString()}` : ''}
          </div>
        </div>
      </div>

      {/* KPIs + cambio rápido de vista/modo + salir */}
      <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-border/60 bg-background/85 px-3 py-1.5 shadow-2xl backdrop-blur-md">
        <div className="hidden md:flex items-center gap-2.5 pr-2 text-xs font-semibold">
          <span className="text-emerald-400">● {online}</span>
          {degraded > 0 && <span className="text-amber-400">● {degraded}</span>}
          <span className="text-red-400">● {offline}</span>
        </div>

        {views.length > 0 && (
          <select
            value={activeView?.id ?? ''}
            onChange={(e) => {
              const found = views.find((v) => v.id === e.target.value) ?? null
              onSelectView(found)
            }}
            className="rounded-lg border border-border/60 bg-secondary/60 px-2 py-1 text-xs text-foreground focus:outline-none cursor-pointer"
          >
            <option value="">Red completa</option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        )}

        <div className="flex items-center rounded-lg bg-secondary/60 p-0.5">
          {(
            [
              { id: 'map', icon: MapIcon, label: 'Mapa' },
              { id: 'topology', icon: Network, label: 'Topología' },
              { id: 'split', icon: Columns2, label: 'Dividido' },
            ] as const
          ).map((m) => {
            const Icon = m.icon
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onViewModeChange(m.id)}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === m.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
                title={m.label}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={onExit}
          className="flex items-center gap-1.5 rounded-lg bg-secondary/70 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-secondary transition-colors"
          title="Salir del modo presentación (Esc)"
        >
          <Minimize2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Salir</span>
        </button>
      </div>
    </div>
  )
}
