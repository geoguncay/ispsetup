/**
 * GeoTowerSheet — Lista rápida de equipos agrupados en una misma torre/ubicación.
 * En móvil se muestra como bottom sheet; en escritorio como tarjeta lateral compacta.
 * Permite inspeccionar cualquier equipo, iniciar reubicación directa o cambiar a vista en abanico.
 */
import { ArrowLeftRight, GitBranch, Move, Radio, Router as RouterIcon, Sparkles, X } from 'lucide-react'
import { statusHex, statusLabel, type NodeType } from '../types'
import type { InfraCluster, InfraDeviceItem } from './infraGrouping'

interface Props {
  cluster: InfraCluster
  isAdmin: boolean
  isSpiderfied: boolean
  onSelectDevice: (type: NodeType, id: string) => void
  onStartMoveNode: (type: NodeType, id: string, name: string) => void
  onOpenSpiderfy: () => void
  onClose: () => void
}

function DeviceKindIcon({ item }: { item: InfraDeviceItem }) {
  if (item.nodeType === 'load_balancer') {
    return <GitBranch className="h-3.5 w-3.5 text-violet-400 shrink-0" />
  }
  if (item.nodeType === 'router') {
    return <RouterIcon className="h-3.5 w-3.5 text-blue-400 shrink-0" />
  }
  if (item.isPtp) {
    return <ArrowLeftRight className="h-3.5 w-3.5 text-teal-400 shrink-0" />
  }
  return <Radio className="h-3.5 w-3.5 text-orange-400 shrink-0" />
}

export function GeoTowerSheet({
  cluster,
  isAdmin,
  isSpiderfied,
  onSelectDevice,
  onStartMoveNode,
  onOpenSpiderfy,
  onClose,
}: Props) {
  return (
    <aside className="absolute inset-x-2 bottom-2 top-auto z-[555] flex max-h-[62dvh] flex-col overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-md animate-fade-in md:inset-x-auto md:left-auto md:right-3 md:top-[68px] md:bottom-auto md:max-h-[calc(100%-6rem)] md:w-80 md:rounded-xl">
      <div className="mx-auto mt-2 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-border/80 md:hidden" />

      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold uppercase tracking-wider text-foreground">
              {cluster.label}
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
              {cluster.items.length}
            </span>
            {cluster.offlineCount > 0 && (
              <span className="rounded-full bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-400">
                {cluster.offlineCount} {cluster.offlineCount === 1 ? 'caído' : 'caídos'}
              </span>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Elige un equipo para inspeccionar o mover
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isSpiderfied && (
            <button
              type="button"
              onClick={onOpenSpiderfy}
              className="flex items-center gap-1 rounded-lg border border-border/60 bg-secondary/50 px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary transition-colors"
              title="Desplegar equipos en abanico sobre el mapa"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              <span className="hidden sm:inline">Abanico</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            title="Cerrar lista"
            aria-label="Cerrar lista"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain p-2 space-y-1">
        {cluster.items.map((item) => {
          const canMove = item.nodeType === 'ap' || isAdmin
          const isDown = item.status === 'offline' || item.status === 'no_internet'
          const dotColor = statusHex(item.status)

          return (
            <div
              key={item.key}
              className="flex items-center gap-1.5 rounded-xl border border-border/50 bg-secondary/35 p-2 hover:border-border hover:bg-secondary/65 transition-colors"
            >
              <button
                type="button"
                onClick={() => onSelectDevice(item.nodeType, item.id)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/70">
                  <DeviceKindIcon item={item} />
                  <span
                    className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-card"
                    style={{ backgroundColor: dotColor }}
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-foreground">{item.name}</span>
                    <span className="shrink-0 rounded bg-background/70 px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground">
                      {item.kindLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px]">
                    <span className={isDown ? 'font-medium text-red-400' : 'text-muted-foreground'}>
                      {statusLabel(item.status)}
                    </span>
                    {item.sub && (
                      <>
                        <span className="text-border">·</span>
                        <span className="truncate font-mono text-muted-foreground">{item.sub}</span>
                      </>
                    )}
                  </div>
                </div>
              </button>

              {canMove && (
                <button
                  type="button"
                  onClick={() => onStartMoveNode(item.nodeType, item.id, item.name)}
                  className="flex shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/60 p-1.5 text-muted-foreground hover:border-sky-400/60 hover:bg-sky-500/15 hover:text-sky-300 transition-colors"
                  title={`Mover ${item.name} en el mapa`}
                  aria-label={`Mover ${item.name}`}
                >
                  <Move className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}
