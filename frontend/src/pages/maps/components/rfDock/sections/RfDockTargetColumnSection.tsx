/**
 * Columna del destino: estación, cliente o AP.
 */
import { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Crosshair, ExternalLink, Minus, Move, Plus, Wifi } from 'lucide-react'
import { type NodeType } from '../../../types'
import type { DockProfile, RfEndpoint } from '../rfDockTypes'
import { cardinalAzimuth, profileUrlFor } from '../rfDockShared'
import { SignalModulationBar } from '../SignalModulationBar'
interface RfDockTargetColumnSectionProps {
  azBA: number
  heightB: number
  movingNodeKey: string | null | undefined
  onFocusNode: ((type: NodeType, id: string) => void) | undefined
  onSelectTargetId: (id: string) => void
  onStartMoveNode: ((type: NodeType, id: string, name: string) => void) | undefined
  profile: DockProfile
  setHeightB: Dispatch<SetStateAction<number>>
  target: RfEndpoint
  targets: RfEndpoint[]
}

export function RfDockTargetColumnSection({ azBA, heightB, movingNodeKey, onFocusNode, onSelectTargetId, onStartMoveNode, profile, setHeightB, target, targets }: RfDockTargetColumnSectionProps) {
  return (
    <>
          {/* Columna derecha: Estación / Cliente / Destino */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#131823] p-3 space-y-2.5">
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-400">
                    <Wifi className="h-3 w-3 text-teal-400" />
                    <span>{target.kindLabel}</span>
                  </div>
                  {targets.length > 1 ? (
                    <select
                      value={target.id}
                      onChange={(e) => onSelectTargetId(e.target.value)}
                      className="mt-0.5 w-full rounded bg-slate-900 px-1.5 py-0.5 text-xs font-bold text-white border border-slate-700 cursor-pointer"
                    >
                      {targets.map((t, idx) => (
                        <option key={t.id} value={t.id}>
                          #{idx + 1} · {t.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="truncate text-sm font-bold text-white">{target.name}</div>
                  )}
                  {target.ip && <div className="font-mono text-[10px] text-teal-400">{target.ip}</div>}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {onStartMoveNode && (
                    <button
                      type="button"
                      onClick={() => onStartMoveNode(target.nodeType, target.nodeId, target.name)}
                      className={`rounded-lg p-1.5 transition-colors ${
                        movingNodeKey === target.id
                          ? 'bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/60'
                          : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white'
                      }`}
                      title={
                        movingNodeKey === target.id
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
                      onClick={() => onFocusNode(target.nodeType, target.nodeId)}
                      className="rounded-lg bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                      title="Centrar en este equipo"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <Link
                    to={profileUrlFor(target.nodeType, target.nodeId)}
                    className="rounded-lg bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                    title="Abrir perfil"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
              <div className="rounded-md bg-slate-900/80 px-2 py-1 font-mono text-[10px] text-slate-300">
                {target.lat.toFixed(5)}, {target.lng.toFixed(5)}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-slate-800/90 bg-slate-900/60 p-2 text-center">
              <div>
                <div className="text-[9px] uppercase text-slate-400">Altura</div>
                <div className="flex items-center justify-center gap-1">
                  <button
                    type="button"
                    onClick={() => setHeightB((h) => Math.max(2, h - 2))}
                    className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                  >
                    <Minus className="h-2.5 w-2.5" />
                  </button>
                  <span className="font-mono text-xs font-semibold text-white">{heightB}m</span>
                  <button
                    type="button"
                    onClick={() => setHeightB((h) => Math.min(120, h + 2))}
                    className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                  >
                    <Plus className="h-2.5 w-2.5" />
                  </button>
                </div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Tilt</div>
                <div className="font-mono text-xs font-semibold text-white">{profile.tiltBA.toFixed(2)}°</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Azimut</div>
                <div className="font-mono text-xs font-semibold text-white">{cardinalAzimuth(azBA)}</div>
              </div>
            </div>

            <SignalModulationBar dbm={profile.signalB} />
          </div>
    </>
  )
}
