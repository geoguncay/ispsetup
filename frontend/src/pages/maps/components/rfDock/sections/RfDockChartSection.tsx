/**
 * Columna central: capacidad, ruido RF y gráfico de terreno y Fresnel.
 */
import { Dispatch, SetStateAction } from 'react'
import { Info } from 'lucide-react'
import { formatDistance } from '../../../types'
import type { DockProfile, DockProfilePoint, RfEndpoint } from '../rfDockTypes'
import { SAMPLES } from '../rfDockShared'
interface RfDockChartSectionProps {
  H: number
  W: number
  distanceM: number
  fresnel1Path: string
  fresnel60Path: string
  fresnel60Stroke: string
  fresnelStroke: string
  hovered: DockProfilePoint | null
  loadingElev: boolean
  noiseLabel: string
  padL: number
  padR: number
  padT: number
  plotW: number
  profile: DockProfile
  rfNoiseDbm: number
  setHoverIdx: Dispatch<SetStateAction<number | null>>
  setRfNoiseDbm: Dispatch<SetStateAction<number>>
  setShowLegend: Dispatch<SetStateAction<boolean>>
  showLegend: boolean
  target: RfEndpoint
  targets: RfEndpoint[]
  terrainPath: string
  terrainStroke: string
  xOf: (t: number) => number
  yOf: (elev: number) => number
  yTicks: number[]
}

export function RfDockChartSection({ H, W, distanceM, fresnel1Path, fresnel60Path, fresnel60Stroke, fresnelStroke, hovered, loadingElev, noiseLabel, padL, padR, padT, plotW, profile, rfNoiseDbm, setHoverIdx, setRfNoiseDbm, setShowLegend, showLegend, target, targets, terrainPath, terrainStroke, xOf, yOf, yTicks }: RfDockChartSectionProps) {
  return (
    <>
          {/* Columna central: Capacidad + Ruido RF + Gráfico SVG de Terreno y Fresnel */}
          <div className="flex flex-col gap-2.5">
            <div className="rounded-xl border border-slate-800 bg-[#131823] px-3.5 py-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-200">Capacity</span>
                <span className="font-mono text-sm font-bold text-white">
                  {profile.cap.mbps} Mbps
                  <span className="ml-1.5 text-[10px] font-normal text-sky-400">{profile.cap.modulation}</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(8, Math.round(profile.cap.ratio * 100))}%`,
                    background: 'linear-gradient(90deg, #1d4ed8 0%, #2563eb 25%, #38bdf8 100%)',
                  }}
                />
              </div>
              <div className="flex items-center gap-3 pt-0.5">
                <span className="text-[11px] text-slate-400 shrink-0">RF Noise</span>
                <input
                  type="range"
                  min={-95}
                  max={-72}
                  step={1}
                  value={rfNoiseDbm}
                  onChange={(e) => setRfNoiseDbm(Number(e.target.value))}
                  className="flex-1 h-1 accent-white cursor-pointer"
                />
                <span className="text-[11px] font-mono text-slate-300 shrink-0 min-w-[92px] text-right">
                  {noiseLabel}
                </span>
              </div>
            </div>

            <div className="relative flex-1 rounded-xl border border-slate-800 bg-[#18202c] px-2.5 pt-2 pb-1.5">
              <div className="mb-0.5 flex items-center justify-between px-2">
                <div className="flex flex-1 items-center gap-2 text-[11px] text-slate-300">
                  <span className="h-px flex-1 bg-slate-600/80" />
                  <span className="font-mono font-semibold text-white">
                    {formatDistance(distanceM)}
                    {loadingElev && <span className="ml-1.5 text-[10px] text-sky-400">(cargando terreno...)</span>}
                  </span>
                  <span className="h-px flex-1 bg-slate-600/80" />
                </div>
                <div className="relative ml-2">
                  <button
                    type="button"
                    onClick={() => setShowLegend((s) => !s)}
                    className={`flex h-5 w-5 items-center justify-center rounded-full border transition-colors ${
                      showLegend
                        ? 'border-sky-400 bg-sky-500/20 text-sky-300'
                        : 'border-sky-500/60 text-sky-400 hover:bg-sky-500/15'
                    }`}
                    title="Leyenda del perfil Fresnel"
                  >
                    <Info className="h-3 w-3" />
                  </button>

                  {showLegend && (
                    <div className="absolute right-0 bottom-full mb-2 z-30 w-44 rounded-xl border border-slate-700 bg-[#181c24]/95 p-3 text-[11px] text-slate-200 shadow-2xl space-y-2">
                      <div className="flex items-center gap-2.5">
                        <span className="h-[1.5px] w-5 bg-slate-300" />
                        <span>Line of Sight</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="h-[2px] w-5 bg-blue-500" />
                        <span>1st Fresnel Zone</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="w-5 border-t-2 border-dashed border-sky-400" />
                        <span>60% Clearance</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="h-2.5 w-5 rounded-sm bg-slate-500" />
                        <span>Terrain</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="h-[126px] w-full select-none"
                onMouseLeave={() => setHoverIdx(null)}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  const relX = ((e.clientX - rect.left) / rect.width) * W
                  const t = Math.max(0, Math.min(1, (relX - padL) / plotW))
                  setHoverIdx(Math.round(t * (SAMPLES - 1)))
                }}
              >
                {yTicks.map((v) => {
                  const y = yOf(v)
                  return (
                    <g key={v}>
                      <line x1={padL} y1={y} x2={padL + 16} y2={y} stroke="#475569" strokeWidth={0.8} opacity={0.5} />
                      <line x1={W - padR - 14} y1={y} x2={W - padR} y2={y} stroke="#475569" strokeWidth={0.8} opacity={0.6} />
                      <text x={W - padR + 5} y={y + 3} className="fill-slate-400 text-[9px] font-mono">
                        {Math.round(v)}m
                      </text>
                    </g>
                  )
                })}

                <path d={terrainPath} fill="#4b5563" fillOpacity={0.52} />
                <path d={terrainStroke} fill="none" stroke="#94a3b8" strokeWidth={1} strokeDasharray="1.5 1.5" />

                <path d={fresnel1Path} fill={fresnelStroke} fillOpacity={0.14} stroke={fresnelStroke} strokeWidth={1.3} />
                <path d={fresnel60Path} fill="none" stroke={fresnel60Stroke} strokeWidth={1.1} strokeDasharray="4 3" />

                <line
                  x1={xOf(0)}
                  y1={yOf(profile.startAnt)}
                  x2={xOf(1)}
                  y2={yOf(profile.endAnt)}
                  stroke="#e2e8f0"
                  strokeWidth={1}
                  opacity={0.85}
                />

                <line x1={xOf(0)} y1={yOf(profile.startGround)} x2={xOf(0)} y2={yOf(profile.startAnt)} stroke="#38bdf8" strokeWidth={1.6} />
                <line x1={xOf(1)} y1={yOf(profile.endGround)} x2={xOf(1)} y2={yOf(profile.endAnt)} stroke="#38bdf8" strokeWidth={1.6} />

                {hovered && (
                  <g>
                    <line
                      x1={xOf(hovered.t)}
                      y1={padT - 6}
                      x2={xOf(hovered.t)}
                      y2={H}
                      stroke="#38bdf8"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      opacity={0.75}
                    />
                    <circle cx={xOf(hovered.t)} cy={yOf(hovered.terrain)} r={3} fill="#94a3b8" />
                    <circle cx={xOf(hovered.t)} cy={yOf(hovered.los)} r={3} fill="#38bdf8" />
                  </g>
                )}

                <circle cx={xOf(0)} cy={yOf(profile.startAnt)} r={8.5} fill="#ffffff" stroke="#3b82f6" strokeWidth={2} />
                <circle cx={xOf(0)} cy={yOf(profile.startAnt) - 2} r={1.6} fill="#2563eb" />
                <circle cx={xOf(0) - 2.4} cy={yOf(profile.startAnt) + 2} r={1.6} fill="#2563eb" />
                <circle cx={xOf(0) + 2.4} cy={yOf(profile.startAnt) + 2} r={1.6} fill="#2563eb" />

                <circle cx={xOf(1)} cy={yOf(profile.endAnt)} r={8.5} fill="#ffffff" stroke="#3b82f6" strokeWidth={2} />
                <text x={xOf(1)} y={yOf(profile.endAnt) + 3.2} textAnchor="middle" className="fill-blue-600 text-[9px] font-bold">
                  {targets.findIndex((t) => t.id === target.id) + 1}
                </text>
              </svg>

              {hovered && (
                <div className="pointer-events-none absolute left-3 top-8 rounded-md border border-slate-700 bg-slate-950/90 px-2 py-1 font-mono text-[10px] text-slate-200 shadow-lg">
                  {formatDistance(hovered.distM)} · Terreno {Math.round(hovered.terrain)}m · Haz {Math.round(hovered.los)}m · Despeje{' '}
                  {(hovered.los - hovered.terrain).toFixed(1)}m
                </div>
              )}
            </div>
          </div>
    </>
  )
}
