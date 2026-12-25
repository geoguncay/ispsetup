/**
 * ApDeviceFormDialog — Crear un AP PtMP o editar un AP/estación existente.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Loader2, MapPin, Radio, Sparkles, Trash2, X } from 'lucide-react'
import api from '@/services/api'
import {
  AP_VENDOR_OPTIONS,
  CHANNEL_WIDTH_OPTIONS,
  createAccessPoint,
  probeAccessPoint,
  updateAccessPoint,
  type AccessPointDevice,
  type ApRole,
  type LinkMode,
} from '@/services/accessPoints'
import type { SiteItem } from '@/components/SiteFormModal'
import type { NodeRef } from '@/pages/maps/mapTypes'
import { SingleApLocationMap } from './ApLocationMapPicker'
import { DEFAULT_BEAMWIDTH_DEG, DEFAULT_COVERAGE_RADIUS_M } from './ApCoverageLayers'
import { PtpDeviceFormDialog } from './PtpDeviceFormDialog'
import { Overlay } from '@/components/ui/Overlay'

interface RouterLite {
  id: string
  name: string
}

interface Props {
  open: boolean
  onClose: () => void
  ap: AccessPointDevice | null
  allAps?: AccessPointDevice[]
  onSuccess: (saved: AccessPointDevice) => void
  onDelete?: (id: string) => void
  canDelete?: boolean
  /** Clases de la capa; permite abrir el formulario sobre otras pantallas (p. ej. el mapa) */
  overlayClassName?: string
  /** Ubicación inicial para alta desde el mapa */
  initialLocation?: { lat: number; lng: number }
}

const parseNum = (v: string): number | null => {
  const t = v.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

const parseIntOrNull = (v: string): number | null => {
  const t = v.trim()
  if (!t) return null
  const n = parseInt(t, 10)
  return Number.isFinite(n) ? n : null
}

const parseRef = (v: string): NodeRef | null => {
  if (!v) return null
  const [type, id] = v.split(':')
  return { type: type as NodeRef['type'], id }
}

export function ApDeviceFormDialog(props: Props) {
  if (!props.open) return null
  // Un equipo PtP se edita como enlace completo, con el mismo formulario que "Agregar enlace PtP"
  if (props.ap?.link_mode === 'ptp') {
    return (
      <PtpDeviceFormDialog
        open
        onClose={props.onClose}
        ap={props.ap}
        allAps={props.allAps}
        canDelete={props.canDelete}
        onDelete={props.onDelete}
        overlayClassName={props.overlayClassName}
        initialLocation={props.initialLocation}
        onSuccess={({ ap }) => props.onSuccess(ap)}
      />
    )
  }
  return <ApDeviceFormDialogContent key={props.ap?.id ?? 'new'} {...props} />
}

function ApDeviceFormDialogContent({
  onClose,
  ap,
  allAps = [],
  onSuccess,
  onDelete,
  canDelete = false,
  overlayClassName,
  initialLocation,
}: Props) {
  const queryClient = useQueryClient()
  const isEdit = Boolean(ap)

  const [name, setName] = useState(ap?.name ?? '')
  // El tipo de enlace y el rol vienen del AP guardado; no se cambian desde este formulario
  const linkMode: LinkMode = ap?.link_mode ?? 'ptmp'
  const role: ApRole = ap?.role ?? 'ap'
  const [siteId, setSiteId] = useState(ap?.site_id ?? '')
  const [routerId, setRouterId] = useState(ap?.router_id ?? '')
  const [connectTo, setConnectTo] = useState(ap?.connect_to ? `${ap.connect_to.type}:${ap.connect_to.id}` : '')
  const [ip, setIp] = useState(ap?.ip ?? '')
  const [vendor, setVendor] = useState(ap?.vendor ?? '')
  const [model, setModel] = useState(ap?.model ?? '')
  const [ssid, setSsid] = useState(ap?.ssid ?? '')
  const [macAddress, setMacAddress] = useState(ap?.mac_address ?? '')
  const [frequencyMhz, setFrequencyMhz] = useState(ap?.frequency_mhz != null ? String(ap.frequency_mhz) : '')
  const [channelWidthMhz, setChannelWidthMhz] = useState(ap?.channel_width_mhz != null ? String(ap.channel_width_mhz) : '')
  const [latitude, setLatitude] = useState(ap?.latitude != null ? String(ap.latitude) : initialLocation ? String(initialLocation.lat) : '')
  const [longitude, setLongitude] = useState(ap?.longitude != null ? String(ap.longitude) : initialLocation ? String(initialLocation.lng) : '')
  const [rotationDeg, setRotationDeg] = useState(ap?.rotation_deg ?? 0)
  const [beamwidth, setBeamwidth] = useState(String(ap?.beamwidth_deg ?? DEFAULT_BEAMWIDTH_DEG))
  const [coverageRadius, setCoverageRadius] = useState(String(ap?.coverage_radius_m ?? DEFAULT_COVERAGE_RADIUS_M))
  const [webHttps, setWebHttps] = useState(ap?.web_https ?? true)
  const [webPort, setWebPort] = useState(ap?.web_port != null ? String(ap.web_port) : '')
  const [snmpEnabled, setSnmpEnabled] = useState(ap?.snmp_enabled ?? true)
  const [snmpCommunity, setSnmpCommunity] = useState('')
  const [clearCommunity, setClearCommunity] = useState(false)
  const [snmpPort, setSnmpPort] = useState(ap?.snmp_port != null ? String(ap.snmp_port) : '')
  const [notes, setNotes] = useState(ap?.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  const [probeFeedback, setProbeFeedback] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null)
  const [mapFlyTarget, setMapFlyTarget] = useState<[number, number] | null>(null)

  const { data: sites = [] } = useQuery<SiteItem[]>({
    queryKey: ['sites-list'],
    queryFn: async () => (await api.get('/sites')).data,
  })
  const { data: routers = [] } = useQuery<RouterLite[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })

  const selectedSite = sites.find((s) => s.id === siteId)

  const handleSiteChange = (nextSiteId: string) => {
    setSiteId(nextSiteId)
    const site = sites.find((s) => s.id === nextSiteId)
    if (site?.latitude != null && site?.longitude != null) {
      setLatitude(String(site.latitude))
      setLongitude(String(site.longitude))
      setMapFlyTarget([site.latitude, site.longitude])
    }
  }

  const copySiteCoords = () => {
    if (selectedSite?.latitude != null && selectedSite?.longitude != null) {
      setLatitude(String(selectedSite.latitude))
      setLongitude(String(selectedSite.longitude))
      setMapFlyTarget([selectedSite.latitude, selectedSite.longitude])
    }
  }

  const handleGetLocation = () => {
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = Number(position.coords.latitude.toFixed(6))
        const lng = Number(position.coords.longitude.toFixed(6))
        setLatitude(String(lat))
        setLongitude(String(lng))
        setMapFlyTarget([lat, lng])
      },
      () => {
        setError('No se pudo obtener tu ubicación actual desde el navegador.')
      },
    )
  }

  const probeMutation = useMutation({
    mutationFn: () =>
      probeAccessPoint({
        ip: ip.trim(),
        snmp_community: snmpCommunity.trim() || null,
        snmp_port: parseIntOrNull(snmpPort),
        ap_id: !clearCommunity && ap?.id ? ap.id : null,
      }),
    onSuccess: (res) => {
      if (res.web_https != null) {
        setWebHttps(res.web_https)
        if (!webPort.trim()) {
          setWebPort('')
        }
      }
      if (!res.reachable) {
        setProbeFeedback({
          type: res.status === 'degraded' ? 'warning' : 'error',
          text: res.error || 'No se obtuvo respuesta SNMP desde esta IP.',
        })
        return
      }
      if (!name.trim() && res.sys_name) setName(res.sys_name)
      if (res.vendor) setVendor(res.vendor)
      if (res.model) setModel(res.model)
      if (res.ssid) setSsid(res.ssid)
      if (res.mac_address) setMacAddress(res.mac_address)
      if (res.frequency_mhz != null) setFrequencyMhz(String(res.frequency_mhz))
      if (
        res.channel_width_mhz != null &&
        (CHANNEL_WIDTH_OPTIONS as readonly number[]).includes(res.channel_width_mhz)
      ) {
        setChannelWidthMhz(String(res.channel_width_mhz))
      }

      const summary = [
        res.model || res.vendor?.toUpperCase(),
        res.ssid ? `SSID ${res.ssid}` : null,
        res.frequency_mhz ? `${res.frequency_mhz} MHz` : null,
        res.connected_stations != null ? `${res.connected_stations} est.` : null,
      ]
        .filter(Boolean)
        .join(' · ')
      setProbeFeedback({
        type: 'success',
        text: summary
          ? `Equipo detectado (${summary}). Campos rellenados automáticamente.`
          : 'Equipo respondió por SNMP. Campos disponibles rellenados.',
      })
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setProbeFeedback({
        type: 'error',
        text: detail || 'No se pudo probar la conexión con el AP.',
      })
    },
  })

  const mutation = useMutation({
    mutationFn: async () => {
      const basePayload = {
        name: name.trim(),
        link_mode: linkMode,
        role: linkMode === 'ptmp' ? 'ap' as ApRole : role,
        site_id: siteId || null,
        router_id: routerId || null,
        ip: ip.trim() || null,
        vendor: vendor || null,
        model: model.trim() || null,
        ssid: ssid.trim() || null,
        mac_address: macAddress.trim() || null,
        frequency_mhz: parseIntOrNull(frequencyMhz),
        channel_width_mhz: parseIntOrNull(channelWidthMhz),
        latitude: parseNum(latitude),
        longitude: parseNum(longitude),
        rotation_deg: rotationDeg,
        beamwidth_deg: parseIntOrNull(beamwidth),
        coverage_radius_m: parseIntOrNull(coverageRadius),
        web_https: webHttps,
        web_port: parseIntOrNull(webPort),
        snmp_enabled: snmpEnabled,
        snmp_port: parseIntOrNull(snmpPort),
        notes: notes.trim() || null,
        connect_to: parseRef(connectTo),
      }
      if (isEdit && ap) {
        const communityPatch = clearCommunity
          ? { snmp_community: '' }
          : snmpCommunity.trim()
            ? { snmp_community: snmpCommunity.trim() }
            : {}
        return updateAccessPoint(ap.id, { ...basePayload, ...communityPatch })
      }
      return createAccessPoint({
        ...basePayload,
        ...(snmpCommunity.trim() ? { snmp_community: snmpCommunity.trim() } : {}),
      })
    },
    onSuccess: (saved) => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      onSuccess(saved)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(detail || 'No se pudo guardar el punto de acceso.')
    },
  })

  const otherAps = allAps.filter((a) => a.id !== ap?.id)

  return (
      <Overlay overlayClassName={overlayClassName ?? "fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"} panelClassName="glass-card flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden border border-border/50 animate-fade-in">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-brand-500/15 border border-brand-500/30 flex items-center justify-center">
              <Radio className="w-4 h-4 text-brand-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-foreground">
                {isEdit ? `Editar ${ap?.name}` : 'Agregar AP'}
              </h2>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form body */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            mutation.mutate()
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* Sección 1: General */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Datos generales</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">IP de gestión</label>
                  <div className="flex items-center gap-2">
                    <input
                      autoFocus={!isEdit}
                      value={ip}
                      onChange={(e) => {
                        setIp(e.target.value)
                        if (probeFeedback) setProbeFeedback(null)
                      }}
                      placeholder="10.20.0.10"
                      className="input-field font-mono flex-1"
                    />
                    <button
                      type="button"
                      disabled={!ip.trim() || probeMutation.isPending}
                      onClick={() => probeMutation.mutate()}
                      title="Consultar el equipo por SNMP y rellenar automáticamente nombre, fabricante, modelo, SSID, MAC y radio"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-brand-500/40 bg-brand-500/15 px-3 py-2 text-xs font-semibold text-brand-300 hover:bg-brand-500/25 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
                    >
                      {probeMutation.isPending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      {probeMutation.isPending ? 'Probando...' : 'Probar SNMP'}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Nombre *</label>
                  <input
                    autoFocus={isEdit}
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="AP Sector Norte 1"
                    className="input-field"
                  />
                </div>
              </div>

              {probeFeedback && (
                <div
                  role={probeFeedback.type === 'error' ? 'alert' : 'status'}
                  className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${probeFeedback.type === 'success'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : probeFeedback.type === 'warning'
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                      : 'border-destructive/30 bg-destructive/10 text-destructive'
                    }`}
                >
                  {probeFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{probeFeedback.text}</span>
                </div>
              )}

              {/* En PtP el equipo editado es un extremo fijo del enlace (su rol no se cambia desde aquí) */}
              {isEdit && linkMode === 'ptp' && (
                <div className={`rounded-xl border p-3 ${role === 'station' ? 'border-teal-500/30 bg-teal-500/5' : 'border-brand-500/30 bg-brand-500/5'}`}>
                  <p className={`text-xs font-bold uppercase tracking-wider ${role === 'station' ? 'text-teal-400' : 'text-brand-400'}`}>
                    {role === 'station' ? 'Extremo B · Estación (Receptor)' : 'Extremo A · AP (Emisor)'}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Fabricante</label>
                  <select
                    value={vendor}
                    onChange={(e) => setVendor(e.target.value)}
                    className="input-field cursor-pointer"
                  >
                    <option value="">Sin especificar</option>
                    {AP_VENDOR_OPTIONS.map((v) => (
                      <option key={v.value} value={v.value}>{v.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Modelo de equipo</label>
                  <input
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="Rocket 5AC Lite / mANTBox 19s"
                    className="input-field"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Sitio / Torre</label>
                  <select
                    value={siteId}
                    onChange={(e) => handleSiteChange(e.target.value)}
                    className="input-field cursor-pointer"
                  >
                    <option value="">Sin sitio</option>
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}{s.latitude != null && s.longitude != null ? ' 📍' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Router asociado</label>
                  <select
                    value={routerId}
                    onChange={(e) => setRouterId(e.target.value)}
                    className="input-field cursor-pointer"
                  >
                    <option value="">Sin router</option>
                    {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Conectado a (topología)</label>
                  <select
                    value={connectTo}
                    onChange={(e) => setConnectTo(e.target.value)}
                    className="input-field cursor-pointer"
                  >
                    <option value="">Sin enlace explícito</option>
                    <optgroup label="Routers">
                      {routers.map((r) => <option key={r.id} value={`router:${r.id}`}>{r.name}</option>)}
                    </optgroup>
                    {otherAps.length > 0 && (
                      <optgroup label="APs y estaciones">
                        {otherAps.map((a) => <option key={a.id} value={`ap:${a.id}`}>{a.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                </div>
              </div>
            </div>

            {/* Sección 2: Radio y acceso web */}
            <div className="space-y-3 pt-3 border-t border-border/50">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Parámetros de radio y acceso web</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">SSID</label>
                  <input value={ssid} onChange={(e) => setSsid(e.target.value)} placeholder="ISP-SECTOR-1" className="input-field" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Frecuencia (MHz)</label>
                  <input
                    type="number"
                    min={1}
                    value={frequencyMhz}
                    onChange={(e) => setFrequencyMhz(e.target.value)}
                    placeholder="5800"
                    className="input-field font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Ancho de canal</label>
                  <select
                    value={channelWidthMhz}
                    onChange={(e) => setChannelWidthMhz(e.target.value)}
                    className="input-field cursor-pointer"
                  >
                    <option value="">Sin especificar</option>
                    {CHANNEL_WIDTH_OPTIONS.map((w) => <option key={w} value={w}>{w} MHz</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">MAC inalámbrica</label>
                  <input
                    value={macAddress}
                    onChange={(e) => setMacAddress(e.target.value)}
                    placeholder="74:83:C2:EC:C4:9C"
                    className="input-field font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Protocolo web</label>
                  <select
                    value={webHttps ? 'https' : 'http'}
                    onChange={(e) => setWebHttps(e.target.value === 'https')}
                    className="input-field cursor-pointer"
                  >
                    <option value="https">HTTPS</option>
                    <option value="http">HTTP</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Puerto web</label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={webPort}
                    onChange={(e) => setWebPort(e.target.value)}
                    placeholder={webHttps ? '443' : '80'}
                    className="input-field font-mono"
                  />
                </div>
              </div>
            </div>

            {/* Sección 3: Monitoreo SNMP */}
            <div className="space-y-3 pt-3 border-t border-border/50">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Monitoreo SNMP</h3>
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={snmpEnabled}
                    onChange={(e) => setSnmpEnabled(e.target.checked)}
                  />
                  Monitorear este AP por SNMP
                </label>
              </div>
              {snmpEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-foreground mb-1">
                      Community personalizada <span className="text-muted-foreground font-normal">(opcional)</span>
                    </label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={snmpCommunity}
                      onChange={(e) => { setSnmpCommunity(e.target.value); setClearCommunity(false) }}
                      placeholder={
                        ap?.snmp_community_set && !clearCommunity
                          ? '•••••••• (personalizada guardada)'
                          : 'Vacío = usar community global (Ajustes → Integraciones)'
                      }
                      className="input-field font-mono"
                    />
                    {ap?.snmp_community_set && !clearCommunity && (
                      <button
                        type="button"
                        onClick={() => { setClearCommunity(true); setSnmpCommunity('') }}
                        className="mt-1 text-[11px] text-amber-400 hover:underline cursor-pointer"
                      >
                        Quitar community personalizada y volver a la global
                      </button>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Puerto SNMP</label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={snmpPort}
                      onChange={(e) => setSnmpPort(e.target.value)}
                      placeholder="Global (161)"
                      className="input-field font-mono"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Notas */}
            <div className="pt-3 border-t border-border/50">
              <label className="block text-xs font-medium text-foreground mb-1">Notas</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Altura en torre, antena conectada, observaciones de mantenimiento..."
                className="input-field resize-none"
              />
            </div>

            {/* Sección 2.5: Ubicación geográfica con mapa interactivo */}
            <div className="space-y-3 pt-3 border-t border-border/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Ubicación geográfica</h3>
                {selectedSite?.latitude != null && selectedSite?.longitude != null && (
                  <button
                    type="button"
                    onClick={copySiteCoords}
                    className="inline-flex items-center gap-1.5 text-xs text-brand-400 hover:text-brand-300 cursor-pointer"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    Copiar coordenadas de "{selectedSite.name}"
                  </button>
                )}
              </div>

              <SingleApLocationMap
                lat={parseNum(latitude)}
                lng={parseNum(longitude)}
                role={linkMode === 'ptp' ? role : 'ap'}
                rotationDeg={rotationDeg}
                beamwidthDeg={parseIntOrNull(beamwidth)}
                coverageRadiusM={parseIntOrNull(coverageRadius)}
                flyTarget={mapFlyTarget}
                onSelect={(lat, lng) => {
                  setLatitude(String(lat))
                  setLongitude(String(lng))
                }}
                onUseCurrentLocation={handleGetLocation}
                onClear={() => {
                  setLatitude('')
                  setLongitude('')
                }}
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Latitud</label>
                  <input
                    type="number"
                    step="0.000001"
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                    placeholder="-0.180653"
                    className="input-field font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Longitud</label>
                  <input
                    type="number"
                    step="0.000001"
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                    placeholder="-78.467834"
                    className="input-field font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-foreground">
                    Orientación sector: <span className="font-mono text-brand-400">{rotationDeg}°</span>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={359}
                    value={rotationDeg}
                    onChange={(e) => setRotationDeg(parseInt(e.target.value, 10))}
                    className="w-full cursor-pointer"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Ancho de haz (°)</label>
                  <input
                    type="number"
                    min={5}
                    max={360}
                    value={beamwidth}
                    onChange={(e) => setBeamwidth(e.target.value)}
                    placeholder="60"
                    className="input-field font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Radio de cobertura (m)</label>
                  <input
                    type="number"
                    min={50}
                    max={100000}
                    value={coverageRadius}
                    onChange={(e) => setCoverageRadius(e.target.value)}
                    placeholder="500"
                    className="input-field font-mono"
                  />
                </div>
              </div>
            </div>

            {error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center gap-3 border-t border-border/50 px-5 py-4">
            {isEdit && canDelete && onDelete && ap && (
              <button
                type="button"
                onClick={() => onDelete(ap.id)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-destructive hover:text-red-400 cursor-pointer mr-auto"
              >
                <Trash2 className="w-4 h-4" />
                Desactivar
              </button>
            )}
            <span className="flex-1" />
            <button type="button" onClick={onClose} className="btn-secondary">Cancelar</button>
            <button type="submit" disabled={mutation.isPending} className="btn-primary">
              {mutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {mutation.isPending ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear AP'}
            </button>
          </div>
        </form>
    </Overlay>
  )
}
