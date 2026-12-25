/**
 * Pestaña de información general del AP.
 */
import { Dispatch, SetStateAction } from 'react'
import { NavigateFunction } from 'react-router-dom'
import { Activity, AlertTriangle, ArrowLeftRight, Cpu, MapPin, Radio, Router as RouterIcon } from 'lucide-react'
import { MapContainer, Marker, Polyline, TileLayer } from 'react-leaflet'
import { useQuery } from '@tanstack/react-query'
import { formatBps, getAccessPoint, type AccessPointDeviceDetail } from '@/services/accessPoints'
import { dbm, formatUptime, mbps, pct, signalTone, TONE_TEXT } from '@/pages/clients/snmpFormat'
import { timeAgo } from '@/pages/clients/connectionStatus'
import { apIcon, stationIcon } from '@/pages/maps/radio/radioIcons'
import { bearingDeg } from '@/pages/maps/radio/geo'
import { ApCoverageCone, ApRotatedMarker, DEFAULT_BEAMWIDTH_DEG, DEFAULT_COVERAGE_RADIUS_M, FitBoundsOnce } from '../../ApCoverageLayers'
import type { ApTab } from '../apProfileTypes'
import { InfoRow } from '../apProfileShared'
interface ApInfoTabSectionProps {
  ap: AccessPointDeviceDetail
  effectiveTab: ApTab
  freq: number | null | undefined
  width: number | null | undefined
  ssid: string | null | undefined
  mac: string | null | undefined
  vendorLabel: string
  m: AccessPointDeviceDetail['monitoring']
  hasCoords: boolean
  setEditOpen: Dispatch<SetStateAction<boolean>>
  navigate: NavigateFunction
}

export function ApInfoTabSection({ ap, effectiveTab, freq, width, ssid, mac, vendorLabel, m, hasCoords, setEditOpen, navigate }: ApInfoTabSectionProps) {
  const isPtp = ap.link_mode === 'ptp'
  // El resumen de pareja no trae coordenadas: se piden por id para orientar el enlace
  const peerQuery = useQuery({
    queryKey: ['access-point', ap.peer?.id ?? ''],
    queryFn: () => getAccessPoint(ap.peer!.id),
    enabled: isPtp && Boolean(ap.peer),
  })
  const peer = peerQuery.data
  const peerCoords: [number, number] | null =
    peer?.latitude != null && peer?.longitude != null ? [peer.latitude, peer.longitude] : null
  const ptpDirection = isPtp && hasCoords && peerCoords !== null
  const ptpBearing = ptpDirection ? bearingDeg([ap.latitude!, ap.longitude!], peerCoords) : 0
  // PtMP: el sector sigue la orientación configurada. PtP: cada extremo apunta a su pareja.
  const rotation = isPtp ? ptpBearing : ap.rotation_deg
  const showCone = hasCoords && ((ap.role === 'ap' && ap.link_mode === 'ptmp') || ptpDirection)
  const beamwidth = ap.beamwidth_deg ?? DEFAULT_BEAMWIDTH_DEG
  const radiusM = ap.coverage_radius_m ?? DEFAULT_COVERAGE_RADIUS_M
  return (
    <>
      {/* ── TAB: INFORMACIÓN ── */}
      {effectiveTab === 'info' && (
        <div className="space-y-6">
          {/* KPIs principales */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">Disp. 24h</p>
              <p className="text-lg font-bold font-mono text-emerald-400 mt-1">
                {ap.availability_24h_pct != null ? `${ap.availability_24h_pct}%` : '—'}
              </p>
            </div>
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">Señal / Ruido</p>
              <p className={`text-lg font-bold font-mono mt-1 ${TONE_TEXT[signalTone(m?.signal_dbm)]}`}>
                {dbm(m?.signal_dbm)}
              </p>
              <p className="text-[11px] font-mono text-muted-foreground">Ruido: {dbm(m?.noise_dbm)}</p>
            </div>
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">CCQ / airMAX</p>
              <p className="text-lg font-bold font-mono text-foreground mt-1">{pct(m?.ccq)}</p>
              {m?.airmax_quality != null && (
                <p className="text-[11px] font-mono text-muted-foreground">
                  Q {pct(m.airmax_quality)} · C {pct(m.airmax_capacity)}
                </p>
              )}
            </div>
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">Estaciones</p>
              <p className="text-lg font-bold font-mono text-cyan-400 mt-1">
                {m?.connected_stations != null ? m.connected_stations : '—'}
              </p>
              {ap.linked_clients_count > 0 && (
                <p className="text-[11px] text-muted-foreground">{ap.linked_clients_count} clientes vinculados</p>
              )}
            </div>
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">Tráfico TX / RX</p>
              <p className="text-sm font-bold font-mono text-sky-400 mt-1">↑ {formatBps(m?.tx_bps)}</p>
              <p className="text-sm font-bold font-mono text-purple-400">↓ {formatBps(m?.rx_bps)}</p>
            </div>
            <div className="glass-card p-4">
              <p className="text-[11px] text-muted-foreground uppercase font-semibold">Uptime / CPU</p>
              <p className="text-lg font-bold font-mono text-foreground mt-1">{formatUptime(m?.uptime_seconds)}</p>
              {m?.cpu_load != null && (
                <p className="text-[11px] font-mono text-muted-foreground flex items-center gap-1">
                  <Cpu className="w-3 h-3" /> CPU {m.cpu_load}%
                </p>
              )}
            </div>
          </div>

          {/* Alerta SNMP si hay error o falta configuración */}
          {m && !m.reachable && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">{m.error || 'Sin respuesta SNMP'}</p>
                <p className="text-amber-300/80 mt-0.5">
                  {m.last_ok_at
                    ? `Última lectura correcta: ${timeAgo(m.last_ok_at)}.`
                    : 'Verifica que SNMP esté habilitado en el equipo y que la community sea correcta.'}
                </p>
              </div>
            </div>
          )}

          {!m && ap.snmp_enabled && ap.ip && !ap.snmp_community_set && !ap.global_snmp_configured && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>
                Aún no hay community SNMP configurada. Configura la community global en{' '}
                <strong>Ajustes → Integraciones → Monitoreo SNMP</strong> o define una community personalizada en{' '}
                <strong>Editar</strong>.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Tarjeta: Equipo y radio */}
            <div className="glass-card p-5 space-y-2">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-3">
                <Radio className="w-4 h-4 text-brand-400" />
                Información del equipo y radio
              </h3>
              <InfoRow label="IP de gestión" value={ap.ip} mono />
              <InfoRow label="Fabricante" value={vendorLabel} />
              {/* <InfoRow label="Modelo" value={ap.model} /> */}
              <InfoRow label="Hostname (SNMP)" value={m?.sys_name} mono />
              <InfoRow label="Firmware / Sistema" value={m?.firmware || m?.sys_descr} mono />
              <InfoRow label="SSID" value={ssid} mono />
              <InfoRow label="MAC inalámbrica" value={mac} mono />
              <InfoRow
                label="Frecuencia / Canal"
                value={[freq ? `${freq} MHz` : null, width ? `${width} MHz` : null].filter(Boolean).join(' · ') || '—'}
                mono
              />
              {(m?.tx_rate_mbps != null || m?.rx_rate_mbps != null) && (
                <InfoRow label="Modulación TX / RX" value={`${mbps(m.tx_rate_mbps)} / ${mbps(m.rx_rate_mbps)}`} mono />
              )}
              <InfoRow label="Sitio" value={ap.site_name} />
              <InfoRow
                label="Router asociado"
                value={
                  ap.router_id && ap.router_name ? (
                    <button
                      type="button"
                      onClick={() => navigate(`/routers/${ap.router_id}`)}
                      className="inline-flex items-center gap-1 text-brand-400 hover:underline cursor-pointer"
                    >
                      <RouterIcon className="w-3.5 h-3.5" />
                      {ap.router_name}
                    </button>
                  ) : (
                    '—'
                  )
                }
              />
              {ap.peer && (
                <InfoRow
                  label={ap.peer.role === 'station' ? 'Estación pareja (PtP)' : 'AP pareja (PtP)'}
                  value={
                    <button
                      type="button"
                      onClick={() => navigate(`/access-points/${ap.peer!.id}`)}
                      className="inline-flex items-center gap-1.5 text-teal-400 hover:underline cursor-pointer"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                      <span>{ap.peer.name}</span>
                      {ap.peer.ip && <span className="font-mono text-[11px] text-muted-foreground">({ap.peer.ip})</span>}
                    </button>
                  }
                />
              )}
              {ap.notes && (
                <div className="pt-3 mt-2 border-t border-border/40">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">Notas</p>
                  <p className="text-xs text-foreground whitespace-pre-wrap">{ap.notes}</p>
                </div>
              )}
            </div>

            {/* Columna derecha: SNMP + Ubicación */}
            <div className="space-y-4">
              <div className="glass-card p-5 space-y-2">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-3">
                  <Activity className="w-4 h-4 text-emerald-400" />
                  Estado del monitoreo SNMP
                </h3>
                <InfoRow label="Monitoreo SNMP" value={ap.snmp_enabled ? 'Activado' : 'Desactivado'} />
                <InfoRow
                  label="Community"
                  value={
                    ap.snmp_community_set
                      ? 'Personalizada (propia de este AP)'
                      : ap.global_snmp_configured
                        ? 'Global (Ajustes → Integraciones)'
                        : 'No configurada'
                  }
                />
                <InfoRow label="Puerto SNMP" value={ap.snmp_port ?? 'Global (161)'} mono />
                <InfoRow label="Intervalo de sondeo" value={`Cada ${ap.snmp_interval_minutes} min`} />
                <InfoRow label="Última consulta" value={m?.checked_at ? timeAgo(m.checked_at) : 'Pendiente'} />
                <InfoRow label="Última lectura OK" value={m?.last_ok_at ? timeAgo(m.last_ok_at) : '—'} />
              </div>

              <div className="glass-card p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-brand-400" />
                    Ubicación geográfica
                  </h3>
                  {hasCoords && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {ap.latitude!.toFixed(5)}, {ap.longitude!.toFixed(5)}
                    </span>
                  )}
                </div>
                {hasCoords ? (
                  <div className="h-52 rounded-xl overflow-hidden border border-border/50">
                    <MapContainer
                      center={[ap.latitude!, ap.longitude!]}
                      zoom={15}
                      scrollWheelZoom={false}
                      className="h-full w-full"
                    >
                      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                      {showCone && (
                        <ApCoverageCone
                          lat={ap.latitude!}
                          lng={ap.longitude!}
                          rotationDeg={rotation}
                          beamwidthDeg={beamwidth}
                          radiusM={radiusM}
                        />
                      )}
                      {ptpDirection && peerCoords && (
                        <>
                          <Polyline
                            positions={[[ap.latitude!, ap.longitude!], peerCoords]}
                            pathOptions={{ color: '#14b8a6', weight: 2, dashArray: '6 6', opacity: 0.9 }}
                          />
                          <Marker position={peerCoords} icon={peer?.role === 'station' ? stationIcon : apIcon} />
                          <FitBoundsOnce points={[[ap.latitude!, ap.longitude!], peerCoords]} />
                        </>
                      )}
                      <ApRotatedMarker
                        position={[ap.latitude!, ap.longitude!]}
                        icon={ap.role === 'station' ? stationIcon : apIcon}
                        rotationDeg={showCone ? rotation : 0}
                      />
                    </MapContainer>
                  </div>
                ) : null}
                {hasCoords && showCone && (
                  <p className="text-[11px] text-muted-foreground">
                    {isPtp
                      ? `Enlace PtP hacia ${ap.peer?.name ?? '—'} · rumbo ${Math.round(rotation)}°`
                      : `Orientación ${ap.rotation_deg}°`}
                    {` · haz ${beamwidth}° · radio ${radiusM} m`}
                  </p>
                )}
                {isPtp && hasCoords && !ap.peer && (
                  <p className="text-[11px] text-muted-foreground">Sin estación enlazada: no hay pareja para orientar el enlace.</p>
                )}
                {isPtp && hasCoords && ap.peer && !peerCoords && (
                  <p className="text-[11px] text-muted-foreground">La pareja no tiene coordenadas: no se puede orientar el enlace.</p>
                )}
                {!hasCoords && (
                  <div className="py-8 text-center text-xs text-muted-foreground border border-dashed border-border/50 rounded-xl">
                    <p>Este AP no tiene coordenadas configuradas.</p>
                    <button
                      type="button"
                      onClick={() => setEditOpen(true)}
                      className="mt-2 text-brand-400 hover:underline font-medium cursor-pointer"
                    >
                      Agregar coordenadas para mostrarlo en el mapa
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
