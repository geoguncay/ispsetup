/**
 * Columna del origen: AP o estación con altura y acciones.
 */
import { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Crosshair, ExternalLink, Minus, Move, Plus } from 'lucide-react'
import { type NodeType } from '../../../types'
import type { DockProfile, RfEndpoint } from '../rfDockTypes'
import { cardinalAzimuth, profileUrlFor } from '../rfDockShared'
import { SignalModulationBar } from '../SignalModulationBar'
interface RfDockSourceColumnSectionProps {
  azAB: number
  heightA: number
  movingNodeKey: string | null | undefined
  onFocusNode: ((type: NodeType, id: string) => void) | undefined
  onStartMoveNode: ((type: NodeType, id: string, name: string) => void) | undefined
  profile: DockProfile
  setHeightA: Dispatch<SetStateAction<number>>
  source: RfEndpoint
}

export function RfDockSourceColumnSection({ azAB, heightA, movingNodeKey, onFocusNode, onStartMoveNode, profile, setHeightA, source }: RfDockSourceColumnSectionProps) {
  return (
    <>
          {/* Columna izquierda: AP / Origen */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#131823] p-3 space-y-2.5">
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">{source.kindLabel}</div>
                  <div className="truncate text-sm font-bold text-white">{source.name}</div>
                  {source.ip && <div className="font-mono text-[10px] text-sky-400">{source.ip}</div>}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {onStartMoveNode && (
                    <button
                      type="button"
                      onClick={() => onStartMoveNode(source.nodeType, source.nodeId, source.name)}
                      className={`rounded-lg p-1.5 transition-colors ${
                        movingNodeKey === source.id
                          ? 'bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/60'
                          : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white'
                      }`}
                      title={
                        movingNodeKey === source.id
                          ? 'Haz clic en el mapa para ubicar este extremo (Esc para cancelar)'
                          : 'Mover ubicación en el mapa'
                      }
                    >
                      <Move className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {onFocusNode && (
                    <button
                      type="button"
                      onClick={() => onFocusNode(source.nodeType, source.nodeId)}
                      className="rounded-lg bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                      title="Centrar en este equipo"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <Link
                    to={profileUrlFor(source.nodeType, source.nodeId)}
                    className="rounded-lg bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                    title="Abrir perfil"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
              <div className="rounded-md bg-slate-900/80 px-2 py-1 font-mono text-[10px] text-slate-300">
                {source.lat.toFixed(5)}, {source.lng.toFixed(5)}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-slate-800/90 bg-slate-900/60 p-2 text-center">
              <div>
                <div className="text-[9px] uppercase text-slate-400">Azimut</div>
                <div className="font-mono text-xs font-semibold text-white">{cardinalAzimuth(azAB)}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Tilt</div>
                <div className="font-mono text-xs font-semibold text-white">{profile.tiltAB.toFixed(2)}°</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Altura</div>
                <div className="flex items-center justify-center gap-1">
                  <button
                    type="button"
                    onClick={() => setHeightA((h) => Math.max(2, h - 2))}
                    className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                  >
                    <Minus className="h-2.5 w-2.5" />
                  </button>
                  <span className="font-mono text-xs font-semibold text-white">{heightA}m</span>
                  <button
                    type="button"
                    onClick={() => setHeightA((h) => Math.min(120, h + 2))}
                    className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                  >
                    <Plus className="h-2.5 w-2.5" />
                  </button>
                </div>
              </div>
            </div>

            <SignalModulationBar dbm={profile.signalA} />
          </div>
    </>
  )
}
