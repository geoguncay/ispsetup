/**
 * RfLinkProfileDock — Ventana unificada de información de enlace y análisis RF estilo UISP:
 * reúne extremos (IP/GPS/perfil), telemetría SNMP (CCQ/tráfico/señal), elevación real del terreno,
 * Línea de Vista, 1.ª Zona de Fresnel, despeje 60%, capacidad/ruido y edición/eliminación del enlace.
 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import { bearingDeg } from '../radio/geo'
import { earthBulgeM, estimateLinkCapacityMbps, firstFresnelRadiusM, fsplDb } from '../geo/rfPhysics'
import { haversineMeters, type LinkKind } from '../types'
import type { RfDockProps, RfEndpoint } from './rfDock/rfDockTypes'
import { SAMPLES } from './rfDock/rfDockShared'
import { RfDockHeaderSection } from './rfDock/sections/RfDockHeaderSection'
import { RfDockPropertiesSection } from './rfDock/sections/RfDockPropertiesSection'
import { RfDockSourceColumnSection } from './rfDock/sections/RfDockSourceColumnSection'
import { RfDockChartSection } from './rfDock/sections/RfDockChartSection'
import { RfDockTargetColumnSection } from './rfDock/sections/RfDockTargetColumnSection'
export type { RfEndpoint } from './rfDock/rfDockTypes'

export function RfLinkProfileDock(props: RfDockProps) {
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
}: RfDockProps & { target: RfEndpoint; onSelectTargetId: (id: string) => void }) {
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
      <RfDockHeaderSection
        channelWidth={channelWidth}
        distanceM={distanceM}
        freqMhz={freqMhz}
        link={link}
        liveCcq={liveCcq}
        liveRxBps={liveRxBps}
        liveTxBps={liveTxBps}
        minimized={minimized}
        onBackToInspector={onBackToInspector}
        onClose={onClose}
        onDeleteLink={onDeleteLink}
        profile={profile}
        saving={saving}
        setMinimized={setMinimized}
        setShowProperties={setShowProperties}
        showProperties={showProperties}
      />

      <RfDockPropertiesSection
        link={link}
        linkDirty={linkDirty}
        linkKind={linkKind}
        linkLabel={linkLabel}
        minimized={minimized}
        onMaterializeLink={onMaterializeLink}
        onUpdateLink={onUpdateLink}
        saving={saving}
        setLinkKind={setLinkKind}
        setLinkLabel={setLinkLabel}
        showProperties={showProperties}
      />

      {!minimized && (
        <div className="overflow-y-auto overscroll-contain grid grid-cols-1 gap-2.5 sm:gap-3 p-2.5 sm:p-3 lg:grid-cols-[260px_1fr_260px]">
      <RfDockSourceColumnSection
        azAB={azAB}
        heightA={heightA}
        movingNodeKey={movingNodeKey}
        onFocusNode={onFocusNode}
        onStartMoveNode={onStartMoveNode}
        profile={profile}
        setHeightA={setHeightA}
        source={source}
      />

      <RfDockChartSection
        H={H}
        W={W}
        distanceM={distanceM}
        fresnel1Path={fresnel1Path}
        fresnel60Path={fresnel60Path}
        fresnel60Stroke={fresnel60Stroke}
        fresnelStroke={fresnelStroke}
        hovered={hovered}
        loadingElev={loadingElev}
        noiseLabel={noiseLabel}
        padL={padL}
        padR={padR}
        padT={padT}
        plotW={plotW}
        profile={profile}
        rfNoiseDbm={rfNoiseDbm}
        setHoverIdx={setHoverIdx}
        setRfNoiseDbm={setRfNoiseDbm}
        setShowLegend={setShowLegend}
        showLegend={showLegend}
        target={target}
        targets={targets}
        terrainPath={terrainPath}
        terrainStroke={terrainStroke}
        xOf={xOf}
        yOf={yOf}
        yTicks={yTicks}
      />

      <RfDockTargetColumnSection
        azBA={azBA}
        heightB={heightB}
        movingNodeKey={movingNodeKey}
        onFocusNode={onFocusNode}
        onSelectTargetId={onSelectTargetId}
        onStartMoveNode={onStartMoveNode}
        profile={profile}
        setHeightB={setHeightB}
        target={target}
        targets={targets}
      />
        </div>
      )}
    </div>
  )
}
