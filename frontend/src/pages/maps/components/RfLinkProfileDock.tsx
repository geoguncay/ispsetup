/**
 * RfLinkProfileDock — Ventana unificada de información de enlace y análisis RF estilo UISP:
 * reúne extremos (IP/GPS/perfil), telemetría SNMP (CCQ/tráfico/señal), elevación real del terreno,
 * Línea de Vista, 1.ª Zona de Fresnel, despeje 60%, capacidad/ruido y edición/eliminación del enlace.
 */
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  Crosshair,
  ExternalLink,
  Info,
  Minus,
  Move,
  Plus,
  Radio,
  Save,
  SlidersHorizontal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react'
import api from '@/services/api'
import { bearingDeg } from '../radio/geo'
import { earthBulgeM, estimateLinkCapacityMbps, firstFresnelRadiusM, fsplDb } from '../geo/rfPhysics'
import {
  formatBps,
  formatDistance,
  haversineMeters,
  LINK_KIND_COLOR,
  LINK_KIND_LABEL,
  type LinkKind,
  type NodeType,
  type SnapshotLink,
} from '../types'

export interface RfEndpoint {
  id: string
  nodeType: NodeType
  nodeId: string
  name: string
  lat: number
  lng: number
  kindLabel: string
  ip?: string | null
  frequencyMhz?: number | null
  channelWidthMhz?: number | null
  antennaHeightM?: number | null
  signalDbm?: number | null
  noiseDbm?: number | null
  ccq?: number | null
  rxBps?: number | null
  txBps?: number | null
}

interface Props {
  source: RfEndpoint
  targets: RfEndpoint[]
  link?: SnapshotLink | null
  initialTargetId?: string
  saving?: boolean
  onFocusNode?: (type: NodeType, id: string) => void
  movingNodeKey?: string | null
  onStartMoveNode?: (type: NodeType, id: string, name: string) => void
  onUpdateLink?: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  onDeleteLink?: (id: string) => void
  onMaterializeLink?: (link: SnapshotLink) => void
  onBackToInspector?: () => void
  onClose: () => void
}

const SAMPLES = 48

function profileUrlFor(type: NodeType, id: string): string {
  switch (type) {
    case 'load_balancer':
      return `/load-balancers/${id}`
    case 'router':
      return `/routers/${id}`
    case 'ap':
      return `/access-points/${id}`
    case 'client':
      return `/clients/${id}`
  }
}

function cardinalAzimuth(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']
  const idx = Math.round((deg % 360) / 45) % 8
  return `${Math.round(deg)}°${dirs[idx]}`
}

function SignalModulationBar({ dbm }: { dbm: number }) {
  const pct = Math.max(4, Math.min(100, ((dbm + 90) / 45) * 100))
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-400">Expected Signal</span>
        <span className="font-mono font-bold text-white">{Math.round(dbm)} dBm</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            background: 'linear-gradient(90deg, #1d4ed8 0%, #3b82f6 55%, #38bdf8 100%)',
          }}
        />
      </div>
      <div className="flex justify-between text-[9px] font-mono text-slate-500">
        <span>1X</span>
        <span>2X</span>
        <span>4X</span>
        <span>6X</span>
      </div>
    </div>
  )
}

export function RfLinkProfileDock(props: Props) {
  const { targets, initialTargetId } = props
  const [selectedTargetId, setSelectedTargetId] = useState(initialTargetId ?? targets[0]?.id ?? '')

  const activeTarget =
    (initialTargetId && targets.find((t) => t.id === initialTargetId)) ||
    targets.find((t) => t.id === selectedTargetId) ||
    targets[0]

  if (!activeTarget) return null

  return (
    <RfLinkProfileDockInner
      {...props}
      target={activeTarget}
      onSelectTargetId={setSelectedTargetId}
    />
  )
}

function RfLinkProfileDockInner({
  source,
  targets,
  target,
  onSelectTargetId,
  link,
  saving = false,
  onFocusNode,
  movingNodeKey,
  onStartMoveNode,
  onUpdateLink,
  onDeleteLink,
  onMaterializeLink,
  onBackToInspector,
  onClose,
}: Props & { target: RfEndpoint; onSelectTargetId: (id: string) => void }) {
  const defaultHeightA = source.antennaHeightM ?? (source.nodeType === 'client' ? 6 : 12)
  const defaultHeightB = target.antennaHeightM ?? (target.nodeType === 'client' ? 6 : 10)
  const [heightA, setHeightA] = useState(defaultHeightA)
  const [heightB, setHeightB] = useState(defaultHeightB)
  const [rfNoiseDbm, setRfNoiseDbm] = useState(-95)
  const [showLegend, setShowLegend] = useState(false)
  const [showProperties, setShowProperties] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  // Estado local para editar propiedades del enlace dentro de la misma ventana
  const [linkKind, setLinkKind] = useState<LinkKind>(link?.kind ?? 'ap')
  const [linkLabel, setLinkLabel] = useState(link?.label ?? '')
  const linkSyncKey = `${link?.id ?? ''}|${link?.kind ?? ''}|${link?.label ?? ''}|${source.id}|${target.id}|${defaultHeightA}|${defaultHeightB}`
  const [prevLinkSyncKey, setPrevLinkSyncKey] = useState(linkSyncKey)
  if (prevLinkSyncKey !== linkSyncKey) {
    setPrevLinkSyncKey(linkSyncKey)
    setLinkKind(link?.kind ?? 'ap')
    setLinkLabel(link?.label ?? '')
    setHeightA(defaultHeightA)
    setHeightB(defaultHeightB)
    setShowProperties(false)
  }

  const freqMhz = source.frequencyMhz || target.frequencyMhz || 5500
  const channelWidth = source.channelWidthMhz || target.channelWidthMhz || 40
  const liveCcq = source.ccq ?? target.ccq
  const liveRxBps = source.rxBps ?? target.rxBps
  const liveTxBps = source.txBps ?? target.txBps

  const distanceM = useMemo(
    () => Math.max(1, haversineMeters([source.lat, source.lng], [target.lat, target.lng])),
    [source.lat, source.lng, target.lat, target.lng],
  )
  const azAB = useMemo(() => bearingDeg([source.lat, source.lng], [target.lat, target.lng]), [source, target])
  const azBA = (azAB + 180) % 360

  const profileCoords = useMemo(() => {
    const pts: { latitude: number; longitude: number }[] = []
    for (let i = 0; i < SAMPLES; i++) {
      const t = i / (SAMPLES - 1)
      pts.push({
        latitude: source.lat + (target.lat - source.lat) * t,
        longitude: source.lng + (target.lng - source.lng) * t,
      })
    }
    return pts
  }, [source.lat, source.lng, target.lat, target.lng])

  const { data: elevResp, isFetching: loadingElev } = useQuery<{ elevations: number[]; source: string }>({
    queryKey: [
      'rf-link-elevation',
      source.lat.toFixed(5),
      source.lng.toFixed(5),
      target.lat.toFixed(5),
      target.lng.toFixed(5),
    ],
    queryFn: async () => (await api.post('/map/elevation', { points: profileCoords })).data,
    staleTime: 10 * 60 * 1000,
    retry: 0,
  })

  const elevations = elevResp?.elevations?.length === SAMPLES ? elevResp.elevations : Array(SAMPLES).fill(0)

  const profile = useMemo(() => {
    const startGround = elevations[0]
    const endGround = elevations[SAMPLES - 1]
    const startAnt = startGround + heightA
    const endAnt = endGround + heightB

    const tiltAB = (Math.atan2(endAnt - startAnt, distanceM) * 180) / Math.PI
    const tiltBA = -tiltAB

    let minElev = Math.min(startGround, endGround)
    let maxElev = Math.max(startAnt, endAnt)
    let minClearanceRatio = Infinity

    const pts = []
    for (let i = 0; i < elevations.length; i++) {
      const rawGround = elevations[i]
      const t = i / (SAMPLES - 1)
      const bulge = earthBulgeM(distanceM, t)
      const terrain = rawGround + bulge
      const los = startAnt + (endAnt - startAnt) * t
      const r1 = firstFresnelRadiusM(distanceM, t, freqMhz)
      const r60 = r1 * 0.6

      if (i > 0 && i < SAMPLES - 1 && r1 > 0.05) {
        const clearance = (los - terrain) / r1
        if (clearance < minClearanceRatio) minClearanceRatio = clearance
      }

      minElev = Math.min(minElev, terrain - 8)
      maxElev = Math.max(maxElev, los + r1 + 6, terrain + 6)
      pts.push({ t, distM: distanceM * t, terrain, los, r1, r60 })
    }

    if (!Number.isFinite(minClearanceRatio)) minClearanceRatio = 1
    const losBlocked = minClearanceRatio < 0
    const fresnelWarn = minClearanceRatio >= 0 && minClearanceRatio < 0.6

    const calcSignal = Math.max(-92, Math.min(-42, 42 - fsplDb(distanceM, freqMhz) + 46 - (losBlocked ? 18 : 0)))
    const signalA = source.signalDbm ?? calcSignal
    const signalB = target.signalDbm ?? Math.max(-92, calcSignal - 4)
    const effectiveSignal = Math.min(signalA, signalB)
    const cap = estimateLinkCapacityMbps(effectiveSignal, rfNoiseDbm, channelWidth, minClearanceRatio)

    return {
      pts,
      minElev,
      maxElev,
      startGround,
      endGround,
      startAnt,
      endAnt,
      tiltAB,
      tiltBA,
      minClearanceRatio,
      losBlocked,
      fresnelWarn,
      signalA,
      signalB,
      cap,
    }
  }, [elevations, heightA, heightB, distanceM, freqMhz, source.signalDbm, target.signalDbm, rfNoiseDbm, channelWidth])

  const W = 460
  const H = 138
  const padL = 22
  const padR = 46
  const padT = 22
  const padB = 12
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const elevRange = Math.max(12, profile.maxElev - profile.minElev)

  const xOf = (t: number) => padL + t * plotW
  const yOf = (elev: number) => padT + (1 - (elev - profile.minElev) / elevRange) * plotH

  const { terrainPath, terrainStroke, fresnel1Path, fresnel60Path } = useMemo(() => {
    const px = (t: number) => padL + t * plotW
    const py = (elev: number) => padT + (1 - (elev - profile.minElev) / elevRange) * plotH
    const stroke = profile.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${px(p.t).toFixed(1)} ${py(p.terrain).toFixed(1)}`).join(' ')
    const fill = `${stroke} L ${px(1).toFixed(1)} ${H} L ${px(0).toFixed(1)} ${H} Z`
    const fresnel = (factor: number) => {
      const upper = profile.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${px(p.t).toFixed(1)} ${py(p.los + p.r1 * factor).toFixed(1)}`).join(' ')
      const lower = [...profile.pts]
        .reverse()
        .map((p) => `L ${px(p.t).toFixed(1)} ${py(p.los - p.r1 * factor).toFixed(1)}`)
        .join(' ')
      return `${upper} ${lower} Z`
    }
    return {
      terrainPath: fill,
      terrainStroke: stroke,
      fresnel1Path: fresnel(1),
      fresnel60Path: fresnel(0.6),
    }
  }, [profile.pts, profile.minElev, elevRange, padL, padT, plotW, plotH, H])

  const yTicks = useMemo(() => {
    const step = elevRange > 300 ? 100 : elevRange > 120 ? 50 : elevRange > 50 ? 25 : 10
    const first = Math.ceil(profile.minElev / step) * step
    const out: number[] = []
    for (let v = first; v <= profile.maxElev; v += step) out.push(v)
    return out.slice(0, 4)
  }, [profile.minElev, profile.maxElev, elevRange])

  const fresnelStroke = profile.losBlocked ? '#ef4444' : profile.fresnelWarn ? '#f59e0b' : '#3b82f6'
  const fresnel60Stroke = profile.losBlocked ? '#fca5a5' : profile.fresnelWarn ? '#fcd34d' : '#60a5fa'
  const hovered = hoverIdx != null ? profile.pts[hoverIdx] : null

  const noiseLabel =
    rfNoiseDbm <= -93
      ? 'Noise Free'
      : rfNoiseDbm <= -85
        ? `Low (${rfNoiseDbm} dBm)`
        : rfNoiseDbm <= -78
          ? `Medium (${rfNoiseDbm} dBm)`
          : `High (${rfNoiseDbm} dBm)`

  const linkDirty = Boolean(link && !link.derived && (linkKind !== link.kind || (linkLabel.trim() || null) !== (link.label || null)))

  return (
    <div className="pointer-events-auto absolute bottom-2 sm:bottom-3 left-1/2 z-[560] flex max-h-[75dvh] sm:max-h-[82dvh] w-[min(1120px,calc(100%-1rem))] sm:w-[min(1120px,calc(100%-1.5rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0d1119]/95 text-slate-100 shadow-2xl backdrop-blur-md animate-fade-in">
      {/* Encabezado unificado con métricas SNMP, estado Fresnel y acciones del enlace */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 px-3 sm:px-4 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          {onBackToInspector && (
            <button
              type="button"
              onClick={onBackToInspector}
              className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
              title="Volver al inspector del AP"
            >
              <ArrowLeft className="h-3 w-3" /> Inspector
            </button>
          )}
          <Radio className="h-3.5 w-3.5 text-sky-400 shrink-0" />
          <span>{link?.label || (link ? LINK_KIND_LABEL[link.kind] : 'Perfil RF y Zona de Fresnel')}</span>
          {link && (
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
              style={{ backgroundColor: `${LINK_KIND_COLOR[link.kind]}cc` }}
            >
              {link.derived ? 'Automático' : LINK_KIND_LABEL[link.kind]}
            </span>
          )}
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300">
            {formatDistance(distanceM)} · {freqMhz} MHz / {channelWidth} MHz
          </span>
          {liveCcq != null && (
            <span className="hidden sm:inline-flex rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
              CCQ {liveCcq.toFixed(0)}%
            </span>
          )}
          {(liveRxBps != null || liveTxBps != null) && (
            <span className="hidden sm:inline-flex rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-sky-300">
              ↓{formatBps(liveRxBps)} {liveTxBps != null ? `· ↑${formatBps(liveTxBps)}` : ''}
            </span>
          )}
          {profile.losBlocked ? (
            <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-300">
              Obstrucción de línea de vista
            </span>
          ) : profile.fresnelWarn ? (
            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              Despeje Fresnel &lt; 60%
            </span>
          ) : (
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              Línea de vista despejada
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {link && (
            <button
              type="button"
              onClick={() => {
                setMinimized(false)
                setShowProperties((v) => !v)
              }}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                showProperties
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700 hover:text-white'
              }`}
              title="Editar tipo, etiqueta o eliminar enlace"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span className="hidden sm:inline">Propiedades</span>
            </button>
          )}
          {link && !link.derived && onDeleteLink && (
            <button
              type="button"
              disabled={saving}
              onClick={() => onDeleteLink(link.id)}
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-1 text-red-400 hover:bg-red-500/20 disabled:opacity-50"
              title="Eliminar enlace"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title={minimized ? 'Expandir panel' : 'Minimizar panel'}
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${minimized ? 'rotate-180' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Barra inline de propiedades del enlace (solo cuando el usuario pulsa "Propiedades") */}
      {!minimized && showProperties && link && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 bg-[#121723] px-4 py-2.5 text-xs">
          {!link.derived && onUpdateLink ? (
            <>
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Tipo:</span>
                <select
                  value={linkKind}
                  onChange={(e) => setLinkKind(e.target.value as LinkKind)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white cursor-pointer"
                >
                  {(Object.keys(LINK_KIND_LABEL) as LinkKind[]).map((k) => (
                    <option key={k} value={k}>
                      {LINK_KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-1 min-w-[200px] items-center gap-2">
                <span className="text-slate-400">Etiqueta:</span>
                <input
                  value={linkLabel}
                  onChange={(e) => setLinkLabel(e.target.value)}
                  placeholder="Ej. SFP1 · 10G / PtP 5.8 GHz"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white"
                />
              </div>
              {linkDirty && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onUpdateLink(link.id, { kind: linkKind, label: linkLabel.trim() || null })}
                  className="btn-primary py-1 px-3 text-xs"
                >
                  <Save className="h-3.5 w-3.5" /> Guardar
                </button>
              )}
            </>
          ) : (
            link.derived &&
            onMaterializeLink && (
              <div className="flex flex-wrap flex-1 items-center justify-between gap-2">
                <span className="text-slate-400">
                  Enlace automático generado por asignación de equipo. Guárdalo para editar su tipo o etiqueta.
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onMaterializeLink(link)}
                  className="btn-secondary py-1 px-3 text-xs"
                >
                  <Activity className="h-3.5 w-3.5" /> Guardar como editable
                </button>
              </div>
            )
          )}
        </div>
      )}

      {!minimized && (
        <div className="overflow-y-auto overscroll-contain grid grid-cols-1 gap-2.5 sm:gap-3 p-2.5 sm:p-3 lg:grid-cols-[260px_1fr_260px]">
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
        </div>
      )}
    </div>
  )
}
