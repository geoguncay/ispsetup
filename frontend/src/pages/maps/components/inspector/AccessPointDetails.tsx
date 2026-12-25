/**
 * Detalle de un punto de acceso en el panel de inspección (cobertura, enlace y acciones).
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Compass, ExternalLink, MapPin, Mountain, Move, Pencil, Radio, Save, Wifi } from 'lucide-react'
import type { SectorCoveragePatch } from '../../geo/SectorCoverageLayer'
import { formatBps, formatDistance, formatUptimeSeconds, signalColor, type NodeType, type SnapshotAccessPoint, type TopologySnapshot } from '../../types'
import { MetricBox, NodeChip, PanelHeader } from './shared'
import { TerrainProfileChart } from './TerrainProfileChart'
import { TerrainTargetSection, type TerrainTarget } from './TerrainTargetSection'

export function AccessPointDetails({
  ap,
  snapshot,
  saving,
  onClose,
  onFocusNode,
  livePatch,
  onPreviewCoverage,
  onUpdateCoverage,
  onEdit,
  isMoving,
  onStartMove,
}: {
  ap: SnapshotAccessPoint | undefined
  snapshot: TopologySnapshot
  saving: boolean
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  livePatch?: SectorCoveragePatch
  onPreviewCoverage?: (id: string, patch: SectorCoveragePatch) => void
  onUpdateCoverage?: (
    id: string,
    patch: { rotation_deg?: number; beamwidth_deg?: number; coverage_radius_m?: number; antenna_height_m?: number | null },
  ) => void
  onEdit?: (ap: SnapshotAccessPoint) => void
  onOpenRfProfile?: () => void
  isMoving?: boolean
  onStartMove?: (type: NodeType, id: string, name: string) => void
}) {
  const [heightM, setHeightM] = useState(ap?.antenna_height_m != null ? String(ap.antenna_height_m) : '')
  const syncKey = `${ap?.id ?? ''}|${ap?.antenna_height_m ?? ''}`
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey)
  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey)
    if (ap) {
      setHeightM(ap.antenna_height_m != null ? String(ap.antenna_height_m) : '')
    }
  }

  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPatchRef = useRef<{ apId: string; patch: SectorCoveragePatch } | null>(null)

  useEffect(() => {
    return () => {
      if (commitTimerRef.current) {
        clearTimeout(commitTimerRef.current)
        commitTimerRef.current = null
      }
      if (pendingPatchRef.current && onUpdateCoverage) {
        onUpdateCoverage(pendingPatchRef.current.apId, pendingPatchRef.current.patch)
        pendingPatchRef.current = null
      }
    }
  }, [onUpdateCoverage])

  if (!ap) return null

  const rotation = livePatch?.rotation_deg ?? ap.rotation_deg ?? 0
  const beamwidth = livePatch?.beamwidth_deg ?? ap.beamwidth_deg ?? 90
  const radius = livePatch?.coverage_radius_m ?? ap.coverage_radius_m ?? 1500

  const handleSliderPreview = (next: SectorCoveragePatch) => {
    onPreviewCoverage?.(ap.id, next)
    pendingPatchRef.current = { apId: ap.id, patch: next }
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
    commitTimerRef.current = setTimeout(() => {
      commitTimerRef.current = null
      if (pendingPatchRef.current && onUpdateCoverage) {
        const { apId, patch } = pendingPatchRef.current
        pendingPatchRef.current = null
        onUpdateCoverage(apId, patch)
      }
    }, 380)
  }

  const flushSliderCommit = () => {
    if (commitTimerRef.current) {
      clearTimeout(commitTimerRef.current)
      commitTimerRef.current = null
    }
    if (pendingPatchRef.current && onUpdateCoverage) {
      const { apId, patch } = pendingPatchRef.current
      pendingPatchRef.current = null
      onUpdateCoverage(apId, patch)
    }
  }

  const isPtp = ap.link_mode === 'ptp' || ap.role === 'station'
  // Pareja del enlace PtP (si existe): el perfil del terreno se traza hacia ese extremo
  const ptpLink = snapshot.links.find(
    (l) => l.kind === 'ptp' && ((l.source_type === 'ap' && l.source_id === ap.id) || (l.target_type === 'ap' && l.target_id === ap.id)),
  )
  const ptpPeerId = ptpLink ? (ptpLink.source_id === ap.id ? ptpLink.target_id : ptpLink.source_id) : null
  const ptpPeer = ptpPeerId ? snapshot.access_points.find((x) => x.id === ptpPeerId) : undefined
  const linkedClients = snapshot.clients.filter((c) => c.access_point_id === ap.id)
  const parentRouter = ap.router_id ? snapshot.routers.find((r) => r.id === ap.router_id) : undefined
  // Equipos conectados para el perfil del terreno: routers enlazados (en cualquier sentido) y clientes asignados
  const terrainTargets: TerrainTarget[] = []
  const seenTargets = new Set<string>()
  const addTarget = (t: TerrainTarget) => {
    if (seenTargets.has(t.id)) return
    seenTargets.add(t.id)
    terrainTargets.push(t)
  }
  for (const l of snapshot.links) {
    const otherType = l.source_type === 'ap' && l.source_id === ap.id ? l.target_type : l.target_type === 'ap' && l.target_id === ap.id ? l.source_type : null
    if (!otherType) continue
    const otherId = l.source_type === 'ap' && l.source_id === ap.id ? l.target_id : l.source_id
    if (otherType !== 'router') continue
    const r = snapshot.routers.find((x) => x.id === otherId)
    if (r && r.latitude != null && r.longitude != null) {
      addTarget({ id: r.id, name: r.name, kind: 'router', lat: r.latitude, lng: r.longitude, heightM: 10 })
    }
  }
  if (parentRouter && parentRouter.latitude != null && parentRouter.longitude != null) {
    addTarget({ id: parentRouter.id, name: parentRouter.name, kind: 'router', lat: parentRouter.latitude, lng: parentRouter.longitude, heightM: 10 })
  }
  for (const c of linkedClients) {
    if (c.latitude != null && c.longitude != null) {
      addTarget({ id: c.id, name: c.full_name, kind: 'client', lat: c.latitude, lng: c.longitude, heightM: 6 })
    }
  }
  const parsedHeight = heightM.trim() === '' ? null : Number(heightM)
  const heightValid = parsedHeight === null || (Number.isFinite(parsedHeight) && parsedHeight >= 0.5 && parsedHeight <= 500)
  const heightDirty = heightValid && parsedHeight !== (ap.antenna_height_m ?? null)

  return (
    <>
      <PanelHeader
        icon={ap.role === 'station' ? Wifi : Radio}
        iconBg={ap.role === 'station' ? 'bg-teal-600' : 'bg-orange-600'}
        kicker={ap.role === 'station' ? 'Antena Estación (PtP)' : isPtp ? 'AP Enlace PtP' : 'AP Sectorial (PtMP)'}
        title={ap.name}
        status={ap.status}
        onClose={onClose}
        onFocus={() => onFocusNode('ap', ap.id)}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <MetricBox
            label="Señal RF"
            value={ap.signal_dbm != null ? `${ap.signal_dbm.toFixed(0)} dBm` : '—'}
            accent={signalColor(ap.signal_dbm)}
          />
          <MetricBox
            label="CCQ"
            value={ap.ccq != null ? `${ap.ccq.toFixed(0)}%` : '—'}
            accent={ap.ccq != null ? (ap.ccq >= 85 ? '#10b981' : ap.ccq >= 70 ? '#f59e0b' : '#ef4444') : undefined}
          />
          <MetricBox label="Tráfico ↓ RX" value={formatBps(ap.rx_bps)} accent="#38bdf8" />
          <MetricBox label="Tráfico ↑ TX" value={formatBps(ap.tx_bps)} accent="#a78bfa" />
          <MetricBox
            label="Frecuencia"
            value={ap.frequency_mhz ? `${ap.frequency_mhz} MHz` : '—'}
          />
          <MetricBox
            label="Canal"
            value={ap.channel_width_mhz ? `${ap.channel_width_mhz} MHz` : '—'}
          />
          <MetricBox
            label="Estaciones SNMP"
            value={ap.connected_stations != null ? `${ap.connected_stations}` : `${linkedClients.length}`}
          />
          <MetricBox label="Uptime" value={formatUptimeSeconds(ap.uptime_seconds)} />
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 text-xs space-y-1">
          {ap.ip && <div><span className="text-muted-foreground">IP:</span> <span className="font-mono">{ap.ip}</span></div>}
          {ap.ssid && <div><span className="text-muted-foreground">SSID:</span> <span className="font-mono">{ap.ssid}</span></div>}
          {(ap.vendor || ap.model) && (
            <div><span className="text-muted-foreground">Equipo:</span> {[ap.vendor, ap.model].filter(Boolean).join(' ')}</div>
          )}
          {ap.noise_dbm != null && <div><span className="text-muted-foreground">Ruido:</span> {ap.noise_dbm} dBm</div>}
          {(ap.tx_rate_mbps || ap.rx_rate_mbps) && (
            <div>
              <span className="text-muted-foreground">Modulación:</span> TX {ap.tx_rate_mbps ?? '—'} / RX {ap.rx_rate_mbps ?? '—'} Mbps
            </div>
          )}
          {ap.cpu_load != null && <div><span className="text-muted-foreground">CPU:</span> {ap.cpu_load.toFixed(0)}%</div>}
          <div>
            <span className="text-muted-foreground">Altura antena:</span>{' '}
            <span className="font-mono">{ap.antenna_height_m != null ? `${ap.antenna_height_m} m` : '12 m (defecto)'}</span>
          </div>
          {ap.latitude != null && ap.longitude != null && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground pt-0.5">
              <MapPin className="h-3 w-3" /> {ap.latitude.toFixed(5)}, {ap.longitude.toFixed(5)}
            </div>
          )}
          {ap.error && <div className="text-red-400 pt-1">Error SNMP: {ap.error}</div>}
        </div>

        {/* Control interactivo de altura de torre y cobertura sectorial */}
        {onUpdateCoverage && (
          <div className="rounded-lg border border-orange-500/25 bg-orange-500/5 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-orange-300">
                <Compass className="h-3.5 w-3.5" /> {isPtp ? 'Altura de instalación' : 'Torre y cobertura RF'}
              </span>
              {heightDirty && (
                <button
                  type="button"
                  disabled={saving || !heightValid}
                  onClick={() => onUpdateCoverage(ap.id, { antenna_height_m: parsedHeight })}
                  className="flex items-center gap-1 rounded-md bg-orange-500 px-2 py-1 text-[10px] font-semibold text-white hover:bg-orange-400 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" /> Aplicar
                </button>
              )}
            </div>
            <div className="space-y-2 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground mb-1">
                  <span>Altura de torre / antena (AGL)</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0.5}
                      max={500}
                      step={0.5}
                      value={heightM}
                      onChange={(e) => setHeightM(e.target.value)}
                      placeholder="12"
                      className="w-16 rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-right font-mono text-[11px] text-foreground focus:outline-none focus:border-orange-400"
                    />
                    <span className="text-[10px]">m</span>
                  </div>
                </div>
              </div>
              {!isPtp && (
                <>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Azimut / Orientación</span>
                      <span className="font-mono text-foreground">{rotation}°</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={359}
                      step={1}
                      value={rotation}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: Number(e.target.value),
                          beamwidth_deg: beamwidth,
                          coverage_radius_m: radius,
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Apertura del sector</span>
                      <span className="font-mono text-foreground">{beamwidth}°</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={360}
                      step={1}
                      value={beamwidth}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: rotation,
                          beamwidth_deg: Number(e.target.value),
                          coverage_radius_m: radius,
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>Alcance visual</span>
                      <span className="font-mono text-foreground">{formatDistance(radius)}</span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={Math.max(10000, radius)}
                      step={10}
                      value={radius}
                      onChange={(e) =>
                        handleSliderPreview({
                          rotation_deg: rotation,
                          beamwidth_deg: beamwidth,
                          coverage_radius_m: Number(e.target.value),
                        })
                      }
                      onPointerUp={flushSliderCommit}
                      onTouchEnd={flushSliderCommit}
                      onKeyUp={flushSliderCommit}
                      className="w-full accent-orange-500 cursor-pointer"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {parentRouter && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Router padre</div>
            <NodeChip label={parentRouter.name} sub={parentRouter.lan_ip || parentRouter.ip} onClick={() => onFocusNode('router', parentRouter.id)} />
          </div>
        )}

        {linkedClients.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Clientes asignados ({linkedClients.length})
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1">
              {linkedClients.slice(0, 20).map((c) => (
                <NodeChip
                  key={c.id}
                  label={c.full_name}
                  sub={[c.ip, c.plan_name].filter(Boolean).join(' · ')}
                  onClick={() => onFocusNode('client', c.id)}
                />
              ))}
              {linkedClients.length > 20 && (
                <p className="text-center text-[10px] text-muted-foreground">y {linkedClients.length - 20} clientes más…</p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-border/60 p-3 space-y-2">

        {ptpPeer && ap.latitude != null && ap.longitude != null && ptpPeer.latitude != null && ptpPeer.longitude != null && (
          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              <Mountain className="h-3.5 w-3.5" /> Perfil del terreno · {ptpPeer.name}
            </div>
            <TerrainProfileChart
              a={{ lat: ap.latitude, lng: ap.longitude, heightM: ap.antenna_height_m ?? 10 }}
              b={{ lat: ptpPeer.latitude, lng: ptpPeer.longitude, heightM: ptpPeer.antenna_height_m ?? 10 }}
              freqMhz={ap.frequency_mhz}
            />
          </div>
        )}
        {!ptpPeer && terrainTargets.length > 0 && ap.latitude != null && ap.longitude != null && (
          <TerrainTargetSection
            origin={{ lat: ap.latitude, lng: ap.longitude, heightM: ap.antenna_height_m ?? 10 }}
            freqMhz={ap.frequency_mhz}
            targets={terrainTargets}
          />
        )}

        <div className="grid grid-cols-2 gap-2">
          {onStartMove && (
            <button
              type="button"
              onClick={() => onStartMove('ap', ap.id, ap.name)}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
                isMoving
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-border/70 bg-secondary/50 text-foreground hover:bg-secondary'
              }`}
            >
              <Move className="h-3.5 w-3.5" /> {isMoving ? 'Haz clic en el mapa o arrastra...' : 'Mover AP'}
            </button>
          )}        
          {onEdit && (
            <button type="button" onClick={() => onEdit(ap)} className="btn-secondary w-full justify-center py-1.5 text-xs">
              <Pencil className="h-3.5 w-3.5" /> Editar AP
            </button>
          )}
        </div>

        <Link to={`/access-points/${ap.id}`} className="btn-primary w-full justify-center py-2 text-xs">
          Ver perfil del AP <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </>
  )
}

