/**
 * PtpDeviceFormDialog — Crear un enlace PtP completo (AP emisor + Estación receptora) de una vez.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Loader2, MapPin, X } from 'lucide-react'
import api from '@/services/api'
import {
  AP_VENDOR_OPTIONS,
  CHANNEL_WIDTH_OPTIONS,
  createPtpPair,
  type AccessPointDevice,
} from '@/services/accessPoints'
import type { SiteItem } from '@/components/SiteFormModal'
import type { NodeRef } from '@/pages/maps/mapTypes'

interface RouterLite {
  id: string
  name: string
}

interface Props {
  open: boolean
  onClose: () => void
  allAps?: AccessPointDevice[]
  onSuccess: (created: { ap: AccessPointDevice; station: AccessPointDevice }) => void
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

export function PtpDeviceFormDialog(props: Props) {
  if (!props.open) return null
  return <PtpDeviceFormDialogContent {...props} />
}

function PtpDeviceFormDialogContent({ onClose, allAps = [], onSuccess }: Props) {
  const queryClient = useQueryClient()

  // Extremo A (AP)
  const [apName, setApName] = useState('')
  const [apIp, setApIp] = useState('')
  const [apSiteId, setApSiteId] = useState('')
  const [apRouterId, setApRouterId] = useState('')
  const [apModel, setApModel] = useState('')
  const [apLat, setApLat] = useState('')
  const [apLng, setApLng] = useState('')

  // Extremo B (Estación)
  const [stName, setStName] = useState('')
  const [stIp, setStIp] = useState('')
  const [stSiteId, setStSiteId] = useState('')
  const [stRouterId, setStRouterId] = useState('')
  const [stModel, setStModel] = useState('')
  const [stLat, setStLat] = useState('')
  const [stLng, setStLng] = useState('')

  // Parámetros compartidos
  const [vendor, setVendor] = useState('')
  const [ssid, setSsid] = useState('')
  const [frequencyMhz, setFrequencyMhz] = useState('')
  const [channelWidthMhz, setChannelWidthMhz] = useState('')
  const [connectTo, setConnectTo] = useState('')
  const [snmpEnabled, setSnmpEnabled] = useState(true)
  const [snmpCommunity, setSnmpCommunity] = useState('')
  const [snmpPort, setSnmpPort] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)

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
    }
  }

  const mutation = useMutation({
    mutationFn: () =>
      createPtpPair({
        ap: {
          name: apName.trim(),
          ip: apIp.trim() || null,
          site_id: apSiteId || null,
          router_id: apRouterId || null,
          model: apModel.trim() || null,
          latitude: parseNum(apLat),
          longitude: parseNum(apLng),
        },
        station: {
          name: stName.trim(),
          ip: stIp.trim() || null,
          site_id: stSiteId || null,
          router_id: stRouterId || null,
          model: stModel.trim() || null,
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
      }),
    onSuccess: (created) => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      onSuccess(created)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(detail || 'No se pudo crear el enlace PtP.')
    },
  })

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="glass-card flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden border border-border/50 animate-fade-in">
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <ArrowLeftRight className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-foreground">Agregar enlace PtP</h2>
              <p className="text-xs text-muted-foreground">
                Crea ambos extremos (AP emisor y Estación receptora) y el enlace punto a punto compartido con el mapa.
              </p>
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
                  <label className="block text-xs font-medium text-foreground mb-1">Nombre del AP *</label>
                  <input autoFocus required value={apName} onChange={(e) => setApName(e.target.value)} placeholder="PtP Torre Principal" className="input-field" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">IP</label>
                    <input value={apIp} onChange={(e) => setApIp(e.target.value)} placeholder="10.20.1.1" className="input-field font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Modelo</label>
                    <input value={apModel} onChange={(e) => setApModel(e.target.value)} placeholder="PowerBeam 5AC" className="input-field" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Sitio</label>
                    <select value={apSiteId} onChange={(e) => setApSiteId(e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin sitio</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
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
                  <label className="block text-xs font-medium text-foreground mb-1">Nombre de la estación *</label>
                  <input required value={stName} onChange={(e) => setStName(e.target.value)} placeholder="PtP Cerro Remoto" className="input-field" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">IP</label>
                    <input value={stIp} onChange={(e) => setStIp(e.target.value)} placeholder="10.20.1.2" className="input-field font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Modelo</label>
                    <input value={stModel} onChange={(e) => setStModel(e.target.value)} placeholder="PowerBeam 5AC" className="input-field" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Sitio</label>
                    <select value={stSiteId} onChange={(e) => setStSiteId(e.target.value)} className="input-field cursor-pointer">
                      <option value="">Sin sitio</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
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
                    <option value="">Detectar por SNMP</option>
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

            {error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          <div className="flex shrink-0 justify-end gap-3 border-t border-border/50 px-5 py-4">
            <button type="button" onClick={onClose} className="btn-secondary">Cancelar</button>
            <button type="submit" disabled={mutation.isPending} className="btn-primary">
              {mutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {mutation.isPending ? 'Creando enlace...' : 'Crear enlace PtP'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
