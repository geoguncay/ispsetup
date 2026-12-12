/**
 * AccessPointProfilePage — Ficha de control y monitoreo de un AP (PtP o PtMP).
 */
import React, { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  BarChart2,
  CheckCircle2,
  ClipboardList,
  Clock,
  Cpu,
  Edit2,
  ExternalLink,
  Link2,
  MapPin,
  Radio,
  RefreshCw,
  Router as RouterIcon,
  Search,
  Server,
  Settings,
  Users,
} from 'lucide-react'
import { MapContainer, Marker, TileLayer } from 'react-leaflet'
import { useAuthStore } from '@/stores/authStore'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import {
  apWebUrl,
  deleteAccessPoint,
  formatBps,
  getAccessPoint,
  getAccessPointHistory,
  linkAllMatchingStations,
  linkStationClient,
  listAccessPoints,
  pollAccessPoint,
  type AccessPointDevice,
  type AccessPointDeviceDetail,
} from '@/services/accessPoints'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'
import { ACTION_LABELS, type AuditLogRecord } from '@/components/auditLogMeta'
import { dbm, formatUptime, mbps, pct, signalTone, TONE_TEXT, VENDOR_LABELS } from '@/pages/clients/snmpFormat'
import { timeAgo } from '@/pages/clients/connectionStatus'
import { apIcon, stationIcon } from '@/pages/maps/radio/radioIcons'
import { ApDeviceFormDialog } from '../ApDeviceFormDialog'
import { ApStatsTab } from './ApStatsTab'

type ApTab = 'info' | 'stations' | 'stats' | 'history'

function InfoRow({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 border-b border-border/40 last:border-b-0 text-sm">
      <span className="text-muted-foreground text-xs shrink-0">{label}</span>
      <span className={`text-right text-foreground text-xs ${mono ? 'font-mono' : ''}`}>{value ?? '—'}</span>
    </div>
  )
}

export function AccessPointProfilePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'

  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = (searchParams.get('tab') ?? 'info') as ApTab
  const setActiveTab = (tab: ApTab) => setSearchParams({ tab }, { replace: true })

  const [editOpen, setEditOpen] = useState(false)
  const [confirmDeactivate, setConfirmDeactivate] = useState(false)
  const [stationSearch, setStationSearch] = useState('')
  const [pollError, setPollError] = useState<string | null>(null)
  const [linkingClientId, setLinkingClientId] = useState<string | null>(null)
  const [linkFeedback, setLinkFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const anyModalOpen = editOpen || confirmDeactivate

  const { data: deviceModules, isLoading: loadingModules } = useQuery({
    queryKey: ['device-modules-settings'],
    queryFn: getDeviceModulesSettings,
  })
  const apsEnabled = deviceModules?.devices_aps_enabled === true

  const { data: ap, isLoading, isError } = useQuery<AccessPointDeviceDetail>({
    queryKey: ['access-point', id],
    queryFn: () => getAccessPoint(id!),
    enabled: Boolean(id) && apsEnabled,
    refetchInterval: anyModalOpen ? false : 15_000,
  })

  const { data: allAps = [] } = useQuery<AccessPointDevice[]>({
    queryKey: ['access-points'],
    queryFn: () => listAccessPoints(),
    enabled: editOpen,
  })

  const { data: history = [], isLoading: loadingHistory } = useQuery<AuditLogRecord[]>({
    queryKey: ['ap-history', id],
    queryFn: () => getAccessPointHistory(id!),
    enabled: Boolean(id) && activeTab === 'history',
    refetchInterval: anyModalOpen ? false : 30_000,
  })

  const pollMutation = useMutation({
    mutationFn: () => pollAccessPoint(id!),
    onSuccess: (updated) => {
      setPollError(null)
      queryClient.setQueryData(['access-point', id], updated)
      queryClient.invalidateQueries({ queryKey: ['access-points'] })
      queryClient.invalidateQueries({ queryKey: ['ap-stats', id] })
      queryClient.invalidateQueries({ queryKey: ['ap-history', id] })
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setPollError(detail || 'No se pudo consultar el AP por SNMP.')
    },
  })

  const deactivateMutation = useMutation({
    mutationFn: () => deleteAccessPoint(id!),
    onSuccess: () => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      navigate('/access-points')
    },
  })

  const invalidateAfterLink = (updated: AccessPointDeviceDetail, clientIds: string[]) => {
    queryClient.setQueryData(['access-point', id], updated)
    for (const key of ['access-points', 'ap-history', 'map-links', 'clients']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
    for (const cid of clientIds) {
      queryClient.invalidateQueries({ queryKey: ['client', cid] })
    }
  }

  const linkOneMutation = useMutation({
    mutationFn: (vars: { clientId: string; clientName: string; stationIp: string }) => {
      setLinkingClientId(vars.clientId)
      return linkStationClient(id!, { client_id: vars.clientId, station_ip: vars.stationIp })
    },
    onSuccess: (updated, vars) => {
      setLinkingClientId(null)
      setLinkFeedback({ type: 'success', text: `Cliente «${vars.clientName}» vinculado a este AP.` })
      invalidateAfterLink(updated, [vars.clientId])
    },
    onError: (err: unknown) => {
      setLinkingClientId(null)
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setLinkFeedback({ type: 'error', text: detail || 'No se pudo vincular el cliente.' })
    },
  })

  const linkAllMutation = useMutation({
    mutationFn: () => linkAllMatchingStations(id!),
    onSuccess: (res) => {
      setLinkFeedback({
        type: 'success',
        text:
          res.linked_count === 1
            ? '1 cliente vinculado automáticamente por coincidencia de IP.'
            : `${res.linked_count} clientes vinculados automáticamente por coincidencia de IP.`,
      })
      invalidateAfterLink(res.detail, res.linked_client_ids)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setLinkFeedback({ type: 'error', text: detail || 'No se pudieron vincular los clientes.' })
    },
  })

  if (loadingModules) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando...</span>
        </div>
      </div>
    )
  }

  if (!apsEnabled) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12 animate-fade-in">
        <Radio className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
        <h2 className="text-lg font-semibold text-foreground mb-2">Módulo de APs desactivado</h2>
        <p className="text-sm text-muted-foreground mb-6">
          El apartado de Puntos de Acceso (PtP y PtMP) está oculto. Un administrador puede activarlo en{' '}
          <strong>Ajustes → Dispositivos</strong>.
        </p>
        {isAdmin && (
          <button onClick={() => navigate('/settings')} className="btn-primary mx-auto">
            <Settings className="w-4 h-4" />
            Ir a Ajustes
          </button>
        )}
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando perfil del AP...</span>
        </div>
      </div>
    )
  }

  if (isError || !ap) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12">
        <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
        <h3 className="text-lg font-semibold text-foreground mb-2">AP no encontrado</h3>
        <p className="text-muted-foreground text-sm mb-6">
          El punto de acceso solicitado no existe o fue eliminado.
        </p>
        <button onClick={() => navigate('/access-points')} className="btn-secondary mx-auto">
          <ArrowLeft className="w-4 h-4" />
          Volver a APs
        </button>
      </div>
    )
  }

  const m = ap.monitoring
  const webUrl = apWebUrl(ap)
  const hasCoords = ap.latitude != null && ap.longitude != null
  const freq = m?.frequency_mhz ?? ap.frequency_mhz
  const width = m?.channel_width_mhz ?? ap.channel_width_mhz
  const ssid = m?.ssid_detected ?? ap.ssid
  const mac = m?.mac_detected ?? ap.mac_address
  const vendorLabel = ap.vendor
    ? (VENDOR_LABELS[ap.vendor] ?? ap.vendor)
    : (m?.vendor_detected ? (VENDOR_LABELS[m.vendor_detected] ?? m.vendor_detected) : '—')

  const tabs: Array<{ id: ApTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'info', label: 'Información', icon: Server },
    { id: 'stations', label: 'Estaciones', icon: Users, badge: ap.stations.length || undefined },
    { id: 'stats', label: 'Estadísticas', icon: BarChart2 },
    { id: 'history', label: 'Historial', icon: ClipboardList },
  ]
  const effectiveTab: ApTab = tabs.some((t) => t.id === activeTab) ? activeTab : 'info'

  const filteredStations = ap.stations.filter((st) => {
    const q = stationSearch.trim().toLowerCase()
    if (!q) return true
    return [st.name, st.mac, st.ip, st.matched_client?.full_name, st.matched_client?.cedula]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
  const linkableCount = ap.stations.filter((st) => st.link_status === 'linkable' && st.matched_client).length

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/access-points')}
            className="w-10 h-10 rounded-lg bg-secondary/50 border border-border flex items-center justify-center hover:bg-secondary transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5 text-foreground" />
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-foreground">{ap.name}</h1>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${ap.link_mode === 'ptp'
                  ? ap.role === 'station'
                    ? 'bg-teal-500/10 text-teal-400 border-teal-500/25'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                  : 'bg-orange-500/10 text-orange-400 border-orange-500/25'
                  }`}
              >
                {ap.link_mode === 'ptp' ? (ap.role === 'station' ? 'PtP · Estación' : 'PtP · AP') : 'PtMP'}
              </span>
              <RouterStatusBadge status={ap.status ?? 'unknown'} />
              {!ap.active && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-secondary text-muted-foreground border border-border">
                  Desactivado
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {[ap.ip, ap.site_name, ap.model].filter(Boolean).join(' · ') || 'Sin detalles adicionales'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {webUrl && (
            <a
              href={webUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary"
              title={`Abrir interfaz web (${webUrl})`}
            >
              <ExternalLink className="w-4 h-4" />
              Abrir web
            </a>
          )}
          {ap.ip && (
            <button
              type="button"
              disabled={pollMutation.isPending}
              onClick={() => pollMutation.mutate()}
              className="btn-secondary cursor-pointer"
              title="Leer estado y métricas por SNMP ahora"
            >
              <RefreshCw className={`w-4 h-4 ${pollMutation.isPending ? 'animate-spin' : ''}`} />
              {pollMutation.isPending ? 'Consultando...' : 'Consultar SNMP'}
            </button>
          )}
          {hasCoords && (
            <button
              type="button"
              onClick={() => navigate('/maps/radio')}
              className="btn-secondary cursor-pointer"
            >
              <MapPin className="w-4 h-4" />
              Mapa
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="btn-primary cursor-pointer"
          >
            <Edit2 className="w-4 h-4" />
            Editar
          </button>
        </div>
      </div>

      {pollError && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {pollError}
        </div>
      )}

      {/* ── Tabs ── */}
      <div className="grid grid-cols-2 md:grid-cols-4 border-b border-border" role="tablist" aria-label="Secciones del AP">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const isActive = effectiveTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`flex shrink-0 items-center justify-center sm:justify-start gap-2 border-b-2 px-3 py-3 text-sm font-semibold transition-all cursor-pointer ${isActive
                ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
              {tab.badge != null && (
                <span className="ml-1 rounded-full bg-brand-500/20 text-brand-300 px-1.5 py-0.5 text-[10px] font-bold">
                  {tab.badge}
                </span>
              )}
            </button>
          )
        })}
      </div>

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
                      className="inline-flex items-center gap-1.5 text-amber-400 hover:underline cursor-pointer"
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
                      <Marker position={[ap.latitude!, ap.longitude!]} icon={ap.role === 'station' ? stationIcon : apIcon} />
                    </MapContainer>
                  </div>
                ) : (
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

      {/* ── TAB: ESTACIONES / CLIENTES ── */}
      {effectiveTab === 'stations' && (
        <div className="space-y-6">
          <div className="glass-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Users className="w-4 h-4 text-cyan-400" />
                  Estaciones conectadas (SNMP)
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Las estaciones cuya IP coincide con un cliente sin AP asignado pueden vincularse directamente desde aquí.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ap.active && linkableCount > 0 && (
                  <button
                    type="button"
                    disabled={linkAllMutation.isPending || linkOneMutation.isPending}
                    onClick={() => linkAllMutation.mutate()}
                    className="btn-primary text-xs py-1.5 px-3 cursor-pointer"
                    title="Vincular todas las estaciones cuya IP coincide con un cliente sin AP asociado"
                  >
                    {linkAllMutation.isPending ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    Vincular disponibles ({linkableCount})
                  </button>
                )}
                {ap.stations.length > 0 && (
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={stationSearch}
                      onChange={(e) => setStationSearch(e.target.value)}
                      placeholder="Filtrar por estación, MAC, IP o cliente..."
                      className="input-field pl-8 text-xs py-1.5"
                    />
                  </div>
                )}
              </div>
            </div>

            {linkFeedback && (
              <div
                role={linkFeedback.type === 'error' ? 'alert' : 'status'}
                className={`rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between gap-3 ${linkFeedback.type === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
                  }`}
              >
                <span className="flex items-center gap-2">
                  {linkFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  {linkFeedback.text}
                </span>
                <button
                  type="button"
                  onClick={() => setLinkFeedback(null)}
                  className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
            )}

            {ap.stations.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border/50 rounded-xl">
                No hay estaciones reportadas por SNMP en la última lectura.
                {ap.ip && (
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => pollMutation.mutate()}
                      className="text-brand-400 hover:underline font-medium cursor-pointer"
                    >
                      Consultar SNMP ahora
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Estación / MAC</th>
                      <th>IP</th>
                      <th>Señal / Ruido</th>
                      <th>CCQ</th>
                      <th>TX / RX</th>
                      <th>Distancia</th>
                      <th>Conectado</th>
                      <th>Cliente / Vínculo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStations.map((st, idx) => {
                      const mc = st.matched_client
                      const isLinkingThis = linkOneMutation.isPending && linkingClientId === mc?.client_id
                      return (
                        <tr key={st.mac || `${st.name}-${idx}`}>
                          <td>
                            <p className="font-medium text-foreground text-xs">{st.name || 'Sin nombre'}</p>
                            <p className="font-mono text-[11px] text-muted-foreground">{st.mac || '—'}</p>
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">{st.ip || '—'}</td>
                          <td className="font-mono text-xs">
                            <span className={`font-semibold ${TONE_TEXT[signalTone(st.signal_dbm)]}`}>
                              {dbm(st.signal_dbm)}
                            </span>
                            {st.noise_dbm != null && (
                              <span className="text-muted-foreground"> / {dbm(st.noise_dbm)}</span>
                            )}
                          </td>
                          <td className="font-mono text-xs">
                            {st.ccq != null ? (
                              <span
                                className="inline-flex items-center gap-1"
                                title={
                                  st.ccq_source === 'cpe'
                                    ? 'CCQ leído desde la antena del cliente (este AP no reporta CCQ por estación)'
                                    : 'CCQ reportado directamente por el AP'
                                }
                              >
                                <span>{pct(st.ccq)}</span>
                                {st.ccq_source === 'cpe' && (
                                  <span className="rounded bg-secondary/70 border border-border/60 px-1 py-0.2 text-[9px] font-sans uppercase text-muted-foreground">
                                    CPE
                                  </span>
                                )}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">
                            {mbps(st.tx_rate_mbps)} / {mbps(st.rx_rate_mbps)}
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">
                            {st.distance_m != null
                              ? st.distance_m >= 1000
                                ? `${(st.distance_m / 1000).toFixed(2)} km`
                                : `${st.distance_m} m`
                              : '—'}
                          </td>
                          <td className="text-xs text-muted-foreground">{formatUptime(st.uptime_seconds)}</td>
                          <td>
                            {st.link_status === 'linked_here' && mc ? (
                              <div className="flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs font-medium text-emerald-300 hover:underline text-left cursor-pointer truncate max-w-[180px]"
                                  title={`${mc.full_name} (${mc.cedula}) — Ya vinculado a este AP`}
                                >
                                  {mc.full_name}
                                </button>
                              </div>
                            ) : st.link_status === 'linkable' && mc && st.ip ? (
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs text-foreground hover:text-brand-400 hover:underline text-left cursor-pointer truncate max-w-[160px]"
                                  title={`${mc.full_name} (${mc.cedula})`}
                                >
                                  {mc.full_name}
                                </button>
                                <button
                                  type="button"
                                  disabled={!ap.active || linkOneMutation.isPending || linkAllMutation.isPending}
                                  onClick={() =>
                                    linkOneMutation.mutate({
                                      clientId: mc.client_id,
                                      clientName: mc.full_name,
                                      stationIp: st.ip!,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-brand-500/40 bg-brand-500/15 px-2.5 py-1 text-[11px] font-semibold text-brand-300 hover:bg-brand-500/25 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
                                  title={`Vincular «${mc.full_name}» a este AP`}
                                >
                                  {isLinkingThis ? (
                                    <RefreshCw className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Link2 className="w-3 h-3" />
                                  )}
                                  Vincular
                                </button>
                              </div>
                            ) : st.link_status === 'linked_other' && mc ? (
                              <div className="space-y-0.5">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs text-muted-foreground hover:text-foreground hover:underline text-left cursor-pointer truncate max-w-[180px] block"
                                  title={`${mc.full_name} (${mc.cedula})`}
                                >
                                  {mc.full_name}
                                </button>
                                <span className="inline-block rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  Asociado a {mc.current_ap_name || 'otro AP'}
                                </span>
                              </div>
                            ) : st.link_status === 'ambiguous' ? (
                              <span className="text-[11px] text-amber-400/90">IP repetida en varios clientes</span>
                            ) : st.link_status === 'no_match' ? (
                              <span className="text-[11px] text-muted-foreground/80">Sin coincidencia</span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground/60">Sin IP</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {ap.linked_clients.length > 0 && (
            <div className="glass-card p-5 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">
                Clientes vinculados ({ap.linked_clients.length})
              </h3>
              <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Cliente</th>
                      <th>Cédula</th>
                      <th>IP</th>
                      <th>Servicio</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ap.linked_clients.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => navigate(`/clients/${c.id}`)}
                        className="cursor-pointer hover:bg-secondary/40"
                      >
                        <td className="font-medium text-foreground text-xs">{c.full_name}</td>
                        <td className="font-mono text-xs text-muted-foreground">{c.cedula}</td>
                        <td className="font-mono text-xs text-muted-foreground">{c.ip || '—'}</td>
                        <td>
                          <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] ${c.active
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                            : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                            }`}>
                            {c.active ? 'Activo' : 'Suspendido'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TAB: ESTADÍSTICAS ── */}
      {effectiveTab === 'stats' && <ApStatsTab apId={ap.id} pollingPaused={anyModalOpen} />}

      {/* ── TAB: HISTORIAL ── */}
      {effectiveTab === 'history' && (
        <div className="glass-card p-5 space-y-4">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-brand-400" />
            Historial de eventos y cambios
          </h3>
          {loadingHistory ? (
            <div className="flex justify-center py-8 text-muted-foreground">
              <RefreshCw className="w-5 h-5 animate-spin" />
            </div>
          ) : history.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">Sin eventos registrados.</p>
          ) : (
            <div className="divide-y divide-border/40">
              {history.map((item) => {
                const summary = typeof item.detail?.summary === 'string' ? item.detail.summary : null
                return (
                  <div key={item.id} className="py-3 flex items-start justify-between gap-4">
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        {ACTION_LABELS[item.action] ?? item.action}
                      </p>
                      {summary && <p className="text-xs text-muted-foreground">{summary}</p>}
                      <p className="text-[11px] text-muted-foreground/80">
                        {item.user_name ? `Por ${item.user_name}` : 'Sistema'}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-muted-foreground shrink-0 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(item.created_at).toLocaleString('es')}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Modal editar ── */}
      <ApDeviceFormDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        ap={ap}
        allAps={allAps}
        canDelete={isAdmin}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['access-point', id] })
          queryClient.invalidateQueries({ queryKey: ['ap-history', id] })
          setEditOpen(false)
        }}
        onDelete={() => {
          setEditOpen(false)
          setConfirmDeactivate(true)
        }}
      />

      <DeactivateDeviceDialog
        open={confirmDeactivate}
        kind="AP"
        isPending={deactivateMutation.isPending}
        onCancel={() => setConfirmDeactivate(false)}
        onConfirm={() => deactivateMutation.mutate()}
      />
    </div>
  )
}
