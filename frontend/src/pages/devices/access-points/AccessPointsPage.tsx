/**
 * AccessPointsPage — Gestión y monitoreo de puntos de acceso (APs PtP y PtMP).
 * Visible en Dispositivos únicamente cuando se activa desde Ajustes → Dispositivos.
 */
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeftRight,
  ExternalLink,
  PlusCircle,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import {
  apWebUrl,
  deleteAccessPoint,
  formatBps,
  listAccessPoints,
  type AccessPointDevice,
  type LinkMode,
} from '@/services/accessPoints'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'
import { dbm, formatUptime, pct, signalTone, TONE_TEXT, VENDOR_LABELS } from '@/pages/clients/snmpFormat'
import type { SiteItem } from '@/components/SiteFormModal'
import { ApDeviceFormDialog } from './ApDeviceFormDialog'
import { PtpDeviceFormDialog } from './PtpDeviceFormDialog'

type ModeFilter = 'all' | LinkMode
type StatusFilter = 'all' | 'online' | 'offline' | 'degraded' | 'unknown'

export function AccessPointsPage() {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [modeFilter, setModeFilter] = useState<ModeFilter>('all')
  const [siteFilter, setSiteFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [search, setSearch] = useState('')

  const [apDialogOpen, setApDialogOpen] = useState(false)
  const [editingAp, setEditingAp] = useState<AccessPointDevice | null>(null)
  const [ptpDialogOpen, setPtpDialogOpen] = useState(false)
  const [confirmDeactivate, setConfirmDeactivate] = useState<string | null>(null)

  const { data: deviceModules, isLoading: loadingModules } = useQuery({
    queryKey: ['device-modules-settings'],
    queryFn: getDeviceModulesSettings,
  })
  const apsEnabled = deviceModules?.devices_aps_enabled === true

  const { data: aps = [], isLoading } = useQuery<AccessPointDevice[]>({
    queryKey: ['access-points'],
    queryFn: () => listAccessPoints(),
    enabled: apsEnabled,
    refetchInterval: 15_000,
  })

  const { data: sites = [] } = useQuery<SiteItem[]>({
    queryKey: ['sites-list'],
    queryFn: async () => (await api.get('/sites')).data,
    enabled: apsEnabled,
  })

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => deleteAccessPoint(id),
    onSuccess: () => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      setConfirmDeactivate(null)
    },
  })

  const filteredAps = useMemo(() => {
    const q = search.trim().toLowerCase()
    return aps.filter((ap) => {
      if (modeFilter !== 'all' && ap.link_mode !== modeFilter) return false
      if (siteFilter && ap.site_id !== siteFilter) return false
      if (statusFilter !== 'all' && ap.status !== statusFilter) return false
      if (q) {
        const hay = [ap.name, ap.ip, ap.ssid, ap.model, ap.vendor, ap.site_name, ap.peer?.name]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [aps, modeFilter, siteFilter, statusFilter, search])

  const stats = useMemo(() => {
    const ptmpCount = aps.filter((a) => a.link_mode === 'ptmp').length
    const ptpCount = aps.filter((a) => a.link_mode === 'ptp').length
    const online = aps.filter((a) => a.status === 'online').length
    const offline = aps.filter((a) => a.status === 'offline').length
    const stations = aps.reduce((acc, a) => acc + (a.monitoring?.connected_stations ?? 0), 0)
    return { total: aps.length, ptmpCount, ptpCount, online, offline, stations }
  }, [aps])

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
          <span>Cargando puntos de acceso...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Radio className="w-6 h-6 text-orange-400" />
            Puntos de Acceso (APs)
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setPtpDialogOpen(true)}
            className="btn-secondary cursor-pointer"
          >
            <ArrowLeftRight className="w-4 h-4 text-amber-400" />
            Agregar enlace PtP
          </button>
          <button
            type="button"
            id="add-ap"
            onClick={() => { setEditingAp(null); setApDialogOpen(true) }}
            className="bg-primary hover:bg-primary-hover text-primary-foreground font-semibold px-4 py-2.5 rounded-lg flex items-center justify-center gap-2 transition-all shadow-lg shadow-primary/20 cursor-pointer text-sm"
          >
            <PlusCircle className="w-4 h-4" />
            Agregar AP PtMP
          </button>
        </div>
      </div>

      {/* ── KPI cards ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs text-muted-foreground">Total APs</p>
            <Radio className="w-4 h-4 text-brand-400" />
          </div>
          <p className="text-2xl font-bold text-brand-400">{stats.total}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {stats.ptmpCount} PtMP · {stats.ptpCount} PtP
          </p>
        </div>
        <div className="glass-card p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs text-muted-foreground">En línea</p>
            <Wifi className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-bold text-emerald-400">{stats.online}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Responden por SNMP</p>
        </div>
        <div className="glass-card p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs text-muted-foreground">Fuera de línea</p>
            <WifiOff className="w-4 h-4 text-red-400" />
          </div>
          <p className="text-2xl font-bold text-red-400">{stats.offline}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Sin respuesta</p>
        </div>
        <div className="glass-card p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs text-muted-foreground">Estaciones conectadas</p>
            <Users className="w-4 h-4 text-cyan-400" />
          </div>
          <p className="text-2xl font-bold text-cyan-400">{stats.stations}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Reportadas vía SNMP</p>
        </div>
      </div>

      {/* ── Filtros ── */}
      {aps.length > 0 && (
        <div className="glass-card p-3 flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg bg-secondary/40 p-0.5 border border-border/50">
            {([
              ['all', 'Todos'],
              ['ptmp', 'PtMP'],
              ['ptp', 'PtP'],
            ] as [ModeFilter, string][]).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setModeFilter(val)}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${modeFilter === val
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
            className="input-field !w-auto text-xs py-1.5 cursor-pointer"
          >
            <option value="">Todos los sitios</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="input-field !w-auto text-xs py-1.5 cursor-pointer"
          >
            <option value="all">Todos los estados</option>
            <option value="online">En línea</option>
            <option value="degraded">Degradado (sin SNMP)</option>
            <option value="offline">Fuera de línea</option>
            <option value="unknown">Sin monitorear</option>
          </select>

          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre, IP, SSID o modelo..."
              className="input-field pl-8 text-xs py-1.5"
            />
          </div>
        </div>
      )}

      {/* ── Tabla de APs ── */}
      {aps.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Radio className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin puntos de acceso registrados</h3>
          <p className="text-muted-foreground text-sm mb-6 max-w-md mx-auto">
            Agrega tu primer sector PtMP o enlace PtP para monitorear señal, CCQ, estaciones conectadas y disponibilidad.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button type="button" onClick={() => { setEditingAp(null); setApDialogOpen(true) }} className="btn-primary">
              <PlusCircle className="w-4 h-4" />
              Agregar AP PtMP
            </button>
            <button type="button" onClick={() => setPtpDialogOpen(true)} className="btn-secondary">
              <ArrowLeftRight className="w-4 h-4 text-amber-400" />
              Agregar enlace PtP
            </button>
          </div>
        </div>
      ) : filteredAps.length === 0 ? (
        <div className="glass-card p-10 text-center text-sm text-muted-foreground">
          No se encontraron APs con los filtros seleccionados.
        </div>
      ) : (
        <div className="glass-card overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Punto de acceso</th>
                <th>Sitio / Enlace</th>
                <th className="hidden md:table-cell">IP / Radio</th>
                <th className="hidden lg:table-cell">Señal / CCQ</th>
                <th className="hidden xl:table-cell">Estaciones / Tráfico</th>
                <th className="hidden lg:table-cell">Uptime</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {filteredAps.map((ap) => {
                const m = ap.monitoring
                const webUrl = apWebUrl(ap)
                const freq = m?.frequency_mhz ?? ap.frequency_mhz
                const width = m?.channel_width_mhz ?? ap.channel_width_mhz
                const ssid = m?.ssid_detected ?? ap.ssid
                const vendorName = ap.vendor
                  ? (VENDOR_LABELS[ap.vendor] ?? ap.vendor)
                  : (m?.vendor_detected ? (VENDOR_LABELS[m.vendor_detected] ?? m.vendor_detected) : null)

                return (
                  <tr
                    key={ap.id}
                    onClick={() => navigate(`/access-points/${ap.id}`)}
                    className="group cursor-pointer hover:bg-secondary/40 transition-colors"
                  >
                    <td>
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center border shrink-0 ${ap.link_mode === 'ptp'
                              ? ap.role === 'station'
                                ? 'bg-teal-900/30 border-teal-700/40 text-teal-400'
                                : 'bg-amber-900/30 border-amber-700/40 text-amber-400'
                              : 'bg-orange-900/30 border-orange-700/40 text-orange-400'
                            }`}
                        >
                          {ap.link_mode === 'ptp' ? (
                            <ArrowLeftRight className="w-4 h-4" />
                          ) : (
                            <Radio className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-medium text-foreground text-sm truncate">{ap.name}</p>
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${ap.link_mode === 'ptp'
                                  ? ap.role === 'station'
                                    ? 'bg-teal-500/10 text-teal-400 border-teal-500/25'
                                    : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                                  : 'bg-orange-500/10 text-orange-400 border-orange-500/25'
                                }`}
                            >
                              {ap.link_mode === 'ptp' ? (ap.role === 'station' ? 'PtP · Estación' : 'PtP · AP') : 'PtMP'}
                            </span>
                          </div>
                          {(ap.model || vendorName) && (
                            <p className="text-xs text-muted-foreground truncate">
                              {[ap.model, vendorName].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="space-y-1">
                        {ap.site_name ? (
                          <span className="inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded bg-brand-500/10 text-brand-400 border border-brand-500/20">
                            {ap.site_name}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground italic">Sin Sitio</span>
                        )}
                        {ap.peer && (
                          <p className="text-[11px] text-muted-foreground">
                            ↔ {ap.peer.name}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="hidden md:table-cell">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          {ap.ip ? (
                            <>
                              <code className="text-xs bg-secondary/50 px-2 py-0.5 rounded text-muted-foreground font-mono">
                                {ap.ip}
                              </code>
                              {webUrl && (
                                <a
                                  href={webUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title={`Abrir interfaz web (${webUrl})`}
                                  className="p-1 rounded text-muted-foreground hover:text-brand-400 hover:bg-secondary/60"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </>
                          ) : (
                            <span className="text-xs text-muted-foreground italic">Sin IP</span>
                          )}
                        </div>
                        {(freq || width || ssid) && (
                          <p className="text-[11px] text-muted-foreground">
                            {[freq ? `${freq} MHz` : null, width ? `${width} MHz` : null, ssid].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="hidden lg:table-cell">
                      {m?.signal_dbm != null || m?.ccq != null ? (
                        <div className="font-mono text-xs space-y-0.5">
                          <p className={`font-semibold ${TONE_TEXT[signalTone(m?.signal_dbm)]}`}>
                            {dbm(m?.signal_dbm)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            CCQ {pct(m?.ccq)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="hidden xl:table-cell">
                      <div className="text-xs space-y-0.5">
                        <p className="font-semibold text-foreground">
                          {m?.connected_stations != null ? `${m.connected_stations} est.` : '—'}
                        </p>
                        {(m?.tx_bps != null || m?.rx_bps != null) && (
                          <p className="text-[11px] font-mono text-muted-foreground">
                            ↑ {formatBps(m?.tx_bps)} · ↓ {formatBps(m?.rx_bps)}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="hidden lg:table-cell">
                      <span className="text-xs text-muted-foreground">
                        {formatUptime(m?.uptime_seconds)}
                      </span>
                    </td>
                    <td>
                      <RouterStatusBadge status={ap.status ?? 'unknown'} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Modales ── */}
      <ApDeviceFormDialog
        open={apDialogOpen}
        onClose={() => { setApDialogOpen(false); setEditingAp(null) }}
        ap={editingAp}
        allAps={aps}
        canDelete={isAdmin}
        onSuccess={(saved) => {
          setApDialogOpen(false)
          const wasEditing = Boolean(editingAp)
          setEditingAp(null)
          if (!wasEditing) navigate(`/access-points/${saved.id}`)
        }}
        onDelete={(id) => {
          setApDialogOpen(false)
          setConfirmDeactivate(id)
        }}
      />

      <PtpDeviceFormDialog
        open={ptpDialogOpen}
        onClose={() => setPtpDialogOpen(false)}
        allAps={aps}
        onSuccess={({ ap }) => {
          setPtpDialogOpen(false)
          navigate(`/access-points/${ap.id}`)
        }}
      />

      <DeactivateDeviceDialog
        open={Boolean(confirmDeactivate)}
        kind="AP"
        isPending={deactivateMutation.isPending}
        onCancel={() => setConfirmDeactivate(null)}
        onConfirm={() => { if (confirmDeactivate) deactivateMutation.mutate(confirmDeactivate) }}
      />
    </div>
  )
}
