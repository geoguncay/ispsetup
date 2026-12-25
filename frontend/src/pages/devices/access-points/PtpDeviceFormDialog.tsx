/**
 * PtpDeviceFormDialog — Crear un enlace PtP completo (AP emisor + Estación receptora) de una vez,
 * o editar uno existente (ambos extremos).
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeftRight, CheckCircle2, Loader2, MapPin, Sparkles, Trash2, X } from 'lucide-react'
import api from '@/services/api'
import {
  AP_VENDOR_OPTIONS,
  CHANNEL_WIDTH_OPTIONS,
  createPtpPair,
  getAccessPoint,
  probeAccessPoint,
  updatePtpPair,
  type AccessPointDevice,
  type PtpDeviceCreatePayload,
} from '@/services/accessPoints'
import type { SiteItem } from '@/components/SiteFormModal'
import { PtpLocationMap } from './ApLocationMapPicker'
import { Overlay } from '@/components/ui/Overlay'
import { parseIntOrNull, parseNum, parseRef, ptpEditTarget, ptpFormInitial } from './ptpFormModel'

interface RouterLite {
  id: string
  name: string
}

interface Props {
  open: boolean
  onClose: () => void
  allAps?: AccessPointDevice[]
  /** Equipo de un enlace PtP existente que se edita; sin él, el formulario crea un enlace nuevo. */
  ap?: AccessPointDevice | null
  canDelete?: boolean
  onDelete?: (id: string) => void
  onSuccess: (saved: { ap: AccessPointDevice; station: AccessPointDevice }) => void
  /** Ubicación inicial del extremo A (AP) para alta desde el mapa */
  initialLocation?: { lat: number; lng: number }
  /** Ubicación inicial del extremo B (estación) para alta desde el mapa */
  initialStationLocation?: { lat: number; lng: number }
  /** Clases de la capa; permite abrir el formulario sobre otras pantallas (p. ej. el mapa) */
  overlayClassName?: string
}

export function PtpDeviceFormDialog(props: Props) {
  // El otro extremo se busca en la lista; si no está ahí, se pide por su id antes de abrir el formulario
  const partnerId = props.ap?.peer?.id ?? ''
  const partnerInList = props.allAps?.find((a) => a.id === partnerId) ?? null
  const partnerQuery = useQuery<AccessPointDevice>({
    queryKey: ['access-point', partnerId],
    queryFn: () => getAccessPoint(partnerId),
    enabled: props.open && Boolean(partnerId) && !partnerInList,
  })
  if (!props.open) return null
  const partner = partnerInList ?? partnerQuery.data ?? null
  if (partnerId && !partner && partnerQuery.isPending) {
    return (
      <Overlay overlayClassName={props.overlayClassName ?? "fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"} panelClassName="glass-card flex items-center gap-2 p-5 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" /> Cargando enlace PtP...
      </Overlay>
    )
  }
  return <PtpDeviceFormDialogContent key={props.ap?.id ?? 'new'} {...props} partner={partner} />
}

function PtpDeviceFormDialogContent({ onClose, allAps = [], ap = null, partner, canDelete = false, onDelete, onSuccess, overlayClassName, initialLocation, initialStationLocation }: Props & { partner: AccessPointDevice | null }) {
  const queryClient = useQueryClient()
  const isEdit = Boolean(ap)
  const edit = ap ? ptpEditTarget(ap, partner) : null
  const init = ptpFormInitial(edit)

  // Extremo A (AP)
  const [apName, setApName] = useState(init.apName)
  const [apIp, setApIp] = useState(init.apIp)
  const [apSiteId, setApSiteId] = useState(init.apSiteId)
  const [apRouterId, setApRouterId] = useState(init.apRouterId)
  const [apModel, setApModel] = useState(init.apModel)
  const [apMac, setApMac] = useState(init.apMac)
  const [apWebHttps, setApWebHttps] = useState(init.apWebHttps)
  const [apLat, setApLat] = useState(init.apLat || (initialLocation ? String(initialLocation.lat) : ''))
  const [apLng, setApLng] = useState(init.apLng || (initialLocation ? String(initialLocation.lng) : ''))

  // Extremo B (Estación)
  const [stName, setStName] = useState(init.stName)
  const [stIp, setStIp] = useState(init.stIp)
  const [stSiteId, setStSiteId] = useState(init.stSiteId)
  const [stRouterId, setStRouterId] = useState(init.stRouterId)
  const [stModel, setStModel] = useState(init.stModel)
  const [stMac, setStMac] = useState(init.stMac)
  const [stWebHttps, setStWebHttps] = useState(init.stWebHttps)
  const [stLat, setStLat] = useState(init.stLat || (initialStationLocation ? String(initialStationLocation.lat) : ''))
  const [stLng, setStLng] = useState(init.stLng || (initialStationLocation ? String(initialStationLocation.lng) : ''))

  // Parámetros compartidos
  const [vendor, setVendor] = useState(init.vendor)
  const [ssid, setSsid] = useState(init.ssid)
  const [frequencyMhz, setFrequencyMhz] = useState(init.frequencyMhz)
  const [channelWidthMhz, setChannelWidthMhz] = useState(init.channelWidthMhz)
  const [connectTo, setConnectTo] = useState(init.connectTo)
  const [snmpEnabled, setSnmpEnabled] = useState(init.snmpEnabled)
  const [snmpCommunity, setSnmpCommunity] = useState(init.snmpCommunity)
  const [snmpPort, setSnmpPort] = useState(init.snmpPort)
  const [notes, setNotes] = useState(init.notes)
  const [error, setError] = useState<string | null>(null)
  const [probingSide, setProbingSide] = useState<'ap' | 'station' | null>(null)
  const [probeMsg, setProbeMsg] = useState<Record<'ap' | 'station', { type: 'success' | 'error'; text: string } | null>>({
    ap: null,
    station: null,
  })
  const [mapActiveSide, setMapActiveSide] = useState<'ap' | 'station'>('ap')
  const [mapFlyTarget, setMapFlyTarget] = useState<[number, number] | null>(null)

  const { data: sites = [] } = useQuery<SiteItem[]>({
    queryKey: ['sites-list'],
    queryFn: async () => (await api.get('/sites')).data,
  })
  const { data: routers = [] } = useQuery<RouterLite[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })

  const copySite = (siteId: string, setLat: (v: string) => void, setLng: (v: string) => void) => {
    const s = sites.find((x) => x.id === siteId)
    if (s?.latitude != null && s?.longitude != null) {
      setLat(String(s.latitude))
      setLng(String(s.longitude))
      setMapFlyTarget([s.latitude, s.longitude])
    }
  }

  const handleSideSiteChange = (side: 'ap' | 'station', nextSiteId: string) => {
    if (side === 'ap') {
      setApSiteId(nextSiteId)
      copySite(nextSiteId, setApLat, setApLng)
    } else {
      setStSiteId(nextSiteId)
      copySite(nextSiteId, setStLat, setStLng)
    }
  }

  const handleUseCurrentLocation = (side: 'ap' | 'station') => {
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = Number(position.coords.latitude.toFixed(6))
        const lng = Number(position.coords.longitude.toFixed(6))
        if (side === 'ap') {
          setApLat(String(lat))
          setApLng(String(lng))
        } else {
          setStLat(String(lat))
          setStLng(String(lng))
        }
        setMapFlyTarget([lat, lng])
      },
      () => {
        setError('No se pudo obtener tu ubicación actual desde el navegador.')
      },
    )
  }

  const probeEndMutation = useMutation({
    mutationFn: (vars: { side: 'ap' | 'station'; ip: string }) => {
      setProbingSide(vars.side)
      return probeAccessPoint({
        ip: vars.ip.trim(),
        snmp_community: snmpCommunity.trim() || null,
        snmp_port: parseIntOrNull(snmpPort),
      })
    },
    onSuccess: (res, vars) => {
      setProbingSide(null)
      if (!res.reachable) {
        setProbeMsg((prev) => ({
          ...prev,
          [vars.side]: { type: 'error', text: res.error || 'Sin respuesta SNMP' },
        }))
        return
      }
      if (vars.side === 'ap') {
        if (!apName.trim() && res.sys_name) setApName(res.sys_name)
        if (res.model) setApModel(res.model)
        if (res.mac_address) setApMac(res.mac_address)
        if (res.web_https != null) setApWebHttps(res.web_https)
      } else {
        if (!stName.trim() && res.sys_name) setStName(res.sys_name)
        if (res.model) setStModel(res.model)
        if (res.mac_address) setStMac(res.mac_address)
        if (res.web_https != null) setStWebHttps(res.web_https)
      }
      if (!vendor && res.vendor) setVendor(res.vendor)
      if (!ssid.trim() && res.ssid) setSsid(res.ssid)
      if (!frequencyMhz.trim() && res.frequency_mhz != null) setFrequencyMhz(String(res.frequency_mhz))
      if (
        !channelWidthMhz &&
        res.channel_width_mhz != null &&
        (CHANNEL_WIDTH_OPTIONS as readonly number[]).includes(res.channel_width_mhz)
      ) {
        setChannelWidthMhz(String(res.channel_width_mhz))
      }
      const label = [res.model || res.vendor?.toUpperCase(), res.ssid ? `SSID ${res.ssid}` : null]
        .filter(Boolean)
        .join(' · ')
      setProbeMsg((prev) => ({
        ...prev,
        [vars.side]: { type: 'success', text: label ? `Detectado: ${label}` : 'Equipo detectado por SNMP' },
      }))
    },
    onError: (err: unknown, vars) => {
      setProbingSide(null)
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setProbeMsg((prev) => ({
        ...prev,
        [vars.side]: { type: 'error', text: detail || 'Error al probar IP' },
      }))
    },
  })

  const mutation = useMutation({
    mutationFn: () => {
      const payload: PtpDeviceCreatePayload = {
        ap: {
          name: apName.trim(),
          ip: apIp.trim() || null,
          site_id: apSiteId || null,
          router_id: apRouterId || null,
          model: apModel.trim() || null,
          mac_address: apMac.trim() || null,
          web_https: apWebHttps,
          latitude: parseNum(apLat),
          longitude: parseNum(apLng),
        },
        station: {
          name: stName.trim(),
          ip: stIp.trim() || null,
          site_id: stSiteId || null,
          router_id: stRouterId || null,
          model: stModel.trim() || null,
          mac_address: stMac.trim() || null,
          web_https: stWebHttps,
          latitude: parseNum(stLat),
          longitude: parseNum(stLng),
        },
        vendor: vendor || null,
        ssid: ssid.trim() || null,
        frequency_mhz: parseIntOrNull(frequencyMhz),
        channel_width_mhz: parseIntOrNull(channelWidthMhz),
        snmp_enabled: snmpEnabled,
        snmp_community: snmpCommunity.trim() || null,
        snmp_port: parseIntOrNull(snmpPort),
        notes: notes.trim() || null,
        connect_to: parseRef(connectTo),
      }
      if (edit) return updatePtpPair(edit.apId, payload)
      return createPtpPair(payload)
    },
    onSuccess: (created) => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      onSuccess(created)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(detail || (isEdit ? 'No se pudo guardar el enlace PtP.' : 'No se pudo crear el enlace PtP.'))
    },
  })

  return (
      <Overlay overlayClassName={overlayClassName ?? "fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"} panelClassName="glass-card flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden border border-border/50 animate-fade-in">
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-500/15 border border-teal-500/30 flex items-center justify-center">
              <ArrowLeftRight className="w-4 h-4 text-teal-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-foreground">{isEdit ? `Editar enlace PtP · ${ap?.name}` : 'Agregar enlace PtP'}</h2>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!apName.trim() || !stName.trim()) return
            if (edit && !edit.apId) {
              setError('No se encontró el extremo AP del enlace.')
              return
            }
            mutation.mutate()
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* Ambos extremos en columnas */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Extremo A: AP */}
              <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-4 space-y-3">
                <p className="text-xs font-bold uppercase tracking-wider text-orange-400">Extremo A · AP (Emisor)</p>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">IP</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      autoFocus
                      value={apIp}
                      onChange={(e) => {
                        setApIp(e.target.value)
                        if (probeMsg.ap) setProbeMsg((p) => ({ ...p, ap: null }))
                      }}
                      placeholder="10.20.1.1"
                      className="input-field font-mono flex-1"
                    />
                    <button
                      type="button"
                      disabled={!apIp.trim() || probeEndMutation.isPending}
                      onClick={() => probeEndMutation.mutate({ side: 'ap', ip: apIp })}
                      className="inline-flex items-center gap-1 rounded-lg border border-orange-500/40 bg-orange-500/15 px-2.5 py-2 text-xs font-semibold text-orange-300 hover:bg-orange-500/25 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
                      title="Probar SNMP y rellenar campos automáticamente"
                    >
                      {probingSide === 'ap' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      Probar SNMP
                    </button>
                  </div>
                  {probeMsg.ap && (
                    <p className={`mt-1.5 text-[11px] flex items-center gap-1 ${probeMsg.ap.type === 'success' ? 'text-emerald-400' : 'text-destructive'}`}>
                      {probeMsg.ap.type === 'success' ? <CheckCircle2 className="w-3 h-3 shrink-0" /> : <AlertTriangle className="w-3 h-3 shrink-0" />}
                      <span className="truncate">{probeMsg.ap.text}</span>
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Nombre del AP *</label>
                    <input required value={apName} onChange={(e) => setApName(e.target.value)} placeholder="PtP Torre Principal" className="input-field" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Modelo</label>
                    <input value={apModel} onChange={(e) => setApModel(e.target.value)} placeholder="PowerBeam 5AC" className="input-field" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Sitio</label>
                    <select value={apSiteId} onChange={(e) => handleSideSiteChange('ap', e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin sitio</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}{s.latitude != null && s.longitude != null ? ' 📍' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Router</label>
                    <select value={apRouterId} onChange={(e) => setApRouterId(e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin router</option>
                      {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Latitud</label>
                    <input type="number" step="any" value={apLat} onChange={(e) => setApLat(e.target.value)} placeholder="-0.18065" className="input-field font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Longitud</label>
                    <input type="number" step="any" value={apLng} onChange={(e) => setApLng(e.target.value)} placeholder="-78.46783" className="input-field font-mono" />
                  </div>
                </div>
                {apSiteId && sites.find((s) => s.id === apSiteId)?.latitude != null && (
                  <button
                    type="button"
                    onClick={() => copySite(apSiteId, setApLat, setApLng)}
                    className="inline-flex items-center gap-1 text-[11px] text-orange-400 hover:underline cursor-pointer"
                  >
                    <MapPin className="w-3 h-3" /> Copiar coordenadas del sitio
                  </button>
                )}
              </div>

              {/* Extremo B: Estación */}
              <div className="rounded-xl border border-teal-500/30 bg-teal-500/5 p-4 space-y-3">
                <p className="text-xs font-bold uppercase tracking-wider text-teal-400">Extremo B · Estación (Receptor)</p>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">IP</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      value={stIp}
                      onChange={(e) => {
                        setStIp(e.target.value)
                        if (probeMsg.station) setProbeMsg((p) => ({ ...p, station: null }))
                      }}
                      placeholder="10.20.1.2"
                      className="input-field font-mono flex-1"
                    />
                    <button
                      type="button"
                      disabled={!stIp.trim() || probeEndMutation.isPending}
                      onClick={() => probeEndMutation.mutate({ side: 'station', ip: stIp })}
                      className="inline-flex items-center gap-1 rounded-lg border border-teal-500/40 bg-teal-500/15 px-2.5 py-2 text-xs font-semibold text-teal-400 hover:bg-teal-500/25 transition-colors disabled:opacity-50 shrink-0 whitespace-nowrap cursor-pointer"
                      title="Probar SNMP y rellenar campos automáticamente"
                    >
                      {probingSide === 'station' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      Probar SNMP
                    </button>
                  </div>
                  {probeMsg.station && (
                    <p className={`mt-1.5 text-[11px] flex items-center gap-1 ${probeMsg.station.type === 'success' ? 'text-emerald-400' : 'text-destructive'}`}>
                      {probeMsg.station.type === 'success' ? <CheckCircle2 className="w-3 h-3 shrink-0" /> : <AlertTriangle className="w-3 h-3 shrink-0" />}
                      <span className="truncate">{probeMsg.station.text}</span>
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Nombre de la estación *</label>
                    <input required value={stName} onChange={(e) => setStName(e.target.value)} placeholder="PtP Cerro Remoto" className="input-field" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Modelo</label>
                    <input value={stModel} onChange={(e) => setStModel(e.target.value)} placeholder="PowerBeam 5AC" className="input-field" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Sitio</label>
                    <select value={stSiteId} onChange={(e) => handleSideSiteChange('station', e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin sitio</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}{s.latitude != null && s.longitude != null ? ' 📍' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Router</label>
                    <select value={stRouterId} onChange={(e) => setStRouterId(e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin router</option>
                      {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Latitud</label>
                    <input type="number" step="any" value={stLat} onChange={(e) => setStLat(e.target.value)} placeholder="-0.21000" className="input-field font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Longitud</label>
                    <input type="number" step="any" value={stLng} onChange={(e) => setStLng(e.target.value)} placeholder="-78.51000" className="input-field font-mono" />
                  </div>
                </div>
                {stSiteId && sites.find((s) => s.id === stSiteId)?.latitude != null && (
                  <button
                    type="button"
                    onClick={() => copySite(stSiteId, setStLat, setStLng)}
                    className="inline-flex items-center gap-1 text-[11px] text-teal-400 hover:underline cursor-pointer"
                  >
                    <MapPin className="w-3 h-3" /> Copiar coordenadas del sitio
                  </button>
                )}
              </div>
            </div>

            {/* Parámetros compartidos */}
            <div className="space-y-3 pt-2 border-t border-border/50">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Parámetros compartidos del enlace</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Fabricante</label>
                  <select value={vendor} onChange={(e) => setVendor(e.target.value)} className="input-field cursor-pointer">
                    <option value="">Sin especificar</option>
                    {AP_VENDOR_OPTIONS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">SSID</label>
                  <input value={ssid} onChange={(e) => setSsid(e.target.value)} placeholder="PTP-NORTE-SUR" className="input-field" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Frecuencia (MHz)</label>
                  <input type="number" min={1} value={frequencyMhz} onChange={(e) => setFrequencyMhz(e.target.value)} placeholder="5800" className="input-field font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Ancho de canal</label>
                  <select value={channelWidthMhz} onChange={(e) => setChannelWidthMhz(e.target.value)} className="input-field cursor-pointer">
                    <option value="">Sin especificar</option>
                    {CHANNEL_WIDTH_OPTIONS.map((w) => <option key={w} value={w}>{w} MHz</option>)}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">AP conectado a (topología)</label>
                  <select value={connectTo} onChange={(e) => setConnectTo(e.target.value)} className="input-field cursor-pointer">
                    <option value="">Sin enlace explícito</option>
                    <optgroup label="Routers">
                      {routers.map((r) => <option key={r.id} value={`router:${r.id}`}>{r.name}</option>)}
                    </optgroup>
                    {allAps.length > 0 && (
                      <optgroup label="APs y estaciones">
                        {allAps.map((a) => <option key={a.id} value={`ap:${a.id}`}>{a.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Community SNMP (opcional)</label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={snmpCommunity}
                    onChange={(e) => setSnmpCommunity(e.target.value)}
                    placeholder="Vacío = global"
                    className="input-field font-mono"
                    disabled={!snmpEnabled}
                  />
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
                    disabled={!snmpEnabled}
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                <input type="checkbox" checked={snmpEnabled} onChange={(e) => setSnmpEnabled(e.target.checked)} />
                Monitorear ambos equipos por SNMP
              </label>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Notas</label>
                <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Observaciones del enlace PtP..." className="input-field resize-none" />
              </div>
            </div>


            {/* Mapa interactivo para ubicar Extremo A y Extremo B */}
            <div className="space-y-3 pt-2 border-t border-border/50">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-brand-400">Ubicación geográfica del enlace</h3>
              <PtpLocationMap
                apLat={parseNum(apLat)}
                apLng={parseNum(apLng)}
                stLat={parseNum(stLat)}
                stLng={parseNum(stLng)}
                activeSide={mapActiveSide}
                onActiveSideChange={setMapActiveSide}
                flyTarget={mapFlyTarget}
                onSelect={(side, lat, lng) => {
                  if (side === 'ap') {
                    setApLat(String(lat))
                    setApLng(String(lng))
                  } else {
                    setStLat(String(lat))
                    setStLng(String(lng))
                  }
                }}
                onUseCurrentLocation={handleUseCurrentLocation}
              />
            </div>


            {error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          <div className="flex shrink-0 justify-end gap-3 border-t border-border/50 px-5 py-4">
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
              {mutation.isPending ? (isEdit ? 'Guardando...' : 'Creando enlace...') : (isEdit ? 'Guardar cambios' : 'Crear enlace PtP')}
            </button>
          </div>
        </form>
    </Overlay>
  )
}
