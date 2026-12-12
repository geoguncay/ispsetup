import { Wifi, Wand2, Copy, Check, Radio, Loader2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ClientFormCtx } from '../useClientForm'
import { generatePassword, suggestPppoeUsername } from '../credentials'
import type { AccessPointDevice } from '@/services/accessPoints'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'

function formatApOptionLabel(ap: AccessPointDevice): string {
  const m = ap.monitoring
  const freq = m?.frequency_mhz ?? ap.frequency_mhz
  const ssid = m?.ssid_detected ?? ap.ssid
  const stations = m?.connected_stations
  const parts = [
    ap.link_mode === 'ptp' ? `${ap.name} (PtP)` : ap.name,
    ap.site_name,
    ssid,
    freq ? `${freq} MHz` : null,
    stations != null ? `${stations} est.` : null,
  ].filter(Boolean)
  return parts.join(' · ')
}

/** Paso 2: medio, AP (dinámico si es radioenlace), router y método de IP (estática o PPPoE). */
export function StepConnection({ ctx }: { ctx: ClientFormCtx }) {
  const {
    errors, register, routers, accessPoints, loadingAccessPoints, accessPointsError,
    watchMedium, setValue, watch,
  } = ctx
  const [copied, setCopied] = useState(false)

  const medium = watchMedium ?? watch('medium') ?? ''
  const selectedRouterId = watch('router_id') ?? ''
  const selectedApId = watch('access_point_id') ?? ''
  const accessMethod = watch('access_method')

  const selectedRouter = routers.find((r) => r.id === selectedRouterId)

  // APs elegibles: sectores PtMP primero, luego APs PtP (excluye estaciones receptoras salvo que ya esté asignada).
  const { matchingAps, otherAps } = useMemo(() => {
    const eligible = accessPoints
      .filter((ap) => ap.role !== 'station' || ap.id === selectedApId)
      .sort((a, b) => {
        if (a.link_mode !== b.link_mode) return a.link_mode === 'ptmp' ? -1 : 1
        return a.name.localeCompare(b.name)
      })
    if (!selectedRouterId) {
      return { matchingAps: eligible, otherAps: [] as AccessPointDevice[] }
    }
    const routerSiteId = selectedRouter?.site_id ?? null
    const matched: AccessPointDevice[] = []
    const rest: AccessPointDevice[] = []
    for (const ap of eligible) {
      const sameRouter = ap.router_id === selectedRouterId
      const sameSite = Boolean(routerSiteId && ap.site_id && ap.site_id === routerSiteId)
      if (sameRouter || sameSite) matched.push(ap)
      else rest.push(ap)
    }
    return { matchingAps: matched, otherAps: rest }
  }, [accessPoints, selectedRouterId, selectedRouter?.site_id, selectedApId])

  const totalEligibleAps = matchingAps.length + otherAps.length
  const selectedAp = accessPoints.find((ap) => ap.id === selectedApId) ?? null

  const fillUsername = () => {
    const suggestion = suggestPppoeUsername(watch('first_name') ?? '', watch('last_name') ?? '')
    if (suggestion) setValue('ppp_username', suggestion, { shouldDirty: true, shouldValidate: true })
  }
  const fillPassword = () => setValue('ppp_password', generatePassword(), { shouldDirty: true, shouldValidate: true })
  const copyCredentials = async () => {
    const text = `Usuario: ${watch('ppp_username') ?? ''}\nContraseña: ${watch('ppp_password') ?? ''}`
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Sin permiso de portapapeles: no hay nada que hacer.
    }
  }

  return (
    <div className="space-y-5 max-w-3xl mx-auto py-4 animate-fade-in">
      <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
        <Wifi className="w-4 h-4" /> Configuración de Red e Internet
      </div>

      <div className="glass-card p-6 border border-border/60 space-y-4 bg-secondary/10">
        {/* Fila 1: Medio de conexión + Selector dinámico de AP cuando es Radioenlace */}
        <div className={`grid grid-cols-1 gap-4 font-sans ${medium === 'radio' ? 'sm:grid-cols-2' : ''}`}>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Medio de conexión *</label>
            <select
              name="medium"
              value={medium}
              onChange={(e) => {
                const next = e.target.value as 'radio' | 'fiber' | 'unspecified' | ''
                setValue('medium', next, { shouldDirty: true, shouldValidate: true })
                if (next !== 'radio') {
                  setValue('access_point_id', '', { shouldDirty: true })
                }
              }}
              className="input-field cursor-pointer font-sans"
            >
              <option value="" disabled>Seleccione el medio…</option>
              <option value="radio">Radioenlace (WISP)</option>
              <option value="fiber">Fibra óptica (GPON)</option>
              <option value="unspecified" hidden>Sin especificar</option>
            </select>
            {errors.medium && <p className="text-xs text-destructive mt-1">{errors.medium.message}</p>}
            {medium === 'unspecified' && !errors.medium && (
              <p className="text-xs text-amber-500 mt-1">
                Medio sin especificar — selecciona radioenlace o fibra para completar el registro.
              </p>
            )}
          </div>

          {medium === 'radio' && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <Radio className="w-4 h-4 text-orange-400" />
                  Punto de acceso (AP)
                </label>
                {loadingAccessPoints ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Loader2 className="w-3 h-3 animate-spin" /> Cargando…
                  </span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    {totalEligibleAps} {totalEligibleAps === 1 ? 'disponible' : 'disponibles'}
                  </span>
                )}
              </div>

              {accessPointsError ? (
                <p className="text-xs text-destructive py-2">
                  No se pudo cargar la lista de APs.
                </p>
              ) : !loadingAccessPoints && totalEligibleAps === 0 ? (
                <p className="text-xs text-muted-foreground py-2">
                  No hay APs registrados. Agrégalos en <strong>Dispositivos → APs</strong> o <strong>Mapas → Radio</strong>.
                </p>
              ) : (
                <select
                  name="access_point_id"
                  value={selectedApId}
                  onChange={(e) => {
                    const apId = e.target.value
                    setValue('access_point_id', apId, { shouldDirty: true, shouldValidate: true })
                    const chosen = accessPoints.find((a) => a.id === apId)
                    if (chosen?.router_id && !selectedRouterId) {
                      setValue('router_id', chosen.router_id, { shouldDirty: true, shouldValidate: true })
                    }
                  }}
                  className="input-field cursor-pointer font-sans"
                >
                  <option value="">Sin AP asignado</option>
                  {selectedRouterId && matchingAps.length > 0 && otherAps.length > 0 ? (
                    <>
                      <optgroup label={`APs de ${selectedRouter?.name ?? 'este router / sitio'}`}>
                        {matchingAps.map((ap) => (
                          <option key={ap.id} value={ap.id}>{formatApOptionLabel(ap)}</option>
                        ))}
                      </optgroup>
                      <optgroup label="Otros APs disponibles">
                        {otherAps.map((ap) => (
                          <option key={ap.id} value={ap.id}>{formatApOptionLabel(ap)}</option>
                        ))}
                      </optgroup>
                    </>
                  ) : (
                    [...matchingAps, ...otherAps].map((ap) => (
                      <option key={ap.id} value={ap.id}>{formatApOptionLabel(ap)}</option>
                    ))
                  )}
                </select>
              )}

              {selectedAp && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground mt-1.5">
                  <RouterStatusBadge status={selectedAp.status ?? 'unknown'} size="sm" />
                  {(selectedAp.monitoring?.ssid_detected ?? selectedAp.ssid) && (
                    <span>
                      SSID: <strong className="text-foreground font-mono">{selectedAp.monitoring?.ssid_detected ?? selectedAp.ssid}</strong>
                    </span>
                  )}
                  {(selectedAp.monitoring?.frequency_mhz ?? selectedAp.frequency_mhz) && (
                    <span className="font-mono">
                      {selectedAp.monitoring?.frequency_mhz ?? selectedAp.frequency_mhz} MHz
                    </span>
                  )}
                  {selectedAp.monitoring?.connected_stations != null && (
                    <span>{selectedAp.monitoring.connected_stations} est.</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Fila 2: Router y Método de asignación de IP */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 font-sans">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Router *</label>
            <select {...register('router_id')} className="input-field cursor-pointer font-sans">
              <option value="">Seleccione router</option>
              {routers.map((r) => (
                <option key={r.id} value={r.id}>{r.name} ({r.ip})</option>
              ))}
            </select>
            {errors.router_id && <p className="text-xs text-destructive mt-1">{errors.router_id.message}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Método de asignación de IP *</label>
            <select {...register('access_method')} className="input-field cursor-pointer font-sans">
              <option value="static">IP Estática</option>
              <option value="pppoe">PPPoE</option>
            </select>
            <p className="text-[11px] text-muted-foreground mt-1">
              Cómo se aprovisiona la IP en el router (address-list + cola, o PPPoE). No es el medio físico.
            </p>
            {errors.access_method && <p className="text-xs text-destructive mt-1">{errors.access_method.message}</p>}
          </div>
        </div>

        {/* Campos condicionales para IP Estática */}
        {accessMethod === 'static' && (
          <div className="space-y-4 border-l-2 border-brand-500 pl-4 py-1.5 mt-2 bg-brand-500/5 rounded-r-lg pr-3">
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">Dirección IP *</label>
              <input
                type="text"
                placeholder="192.168.10.50"
                {...register('ip')}
                className="input-field font-mono"
              />
              {errors.ip && <p className="text-xs text-destructive mt-1">{errors.ip.message}</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">Notas de Red</label>
              <input
                type="text"
                placeholder="Ej: Puerto switch #3, VLAN 10, etc."
                {...register('notes_ip')}
                className="input-field"
              />
            </div>
          </div>
        )}

        {/* Campos condicionales para PPPoE */}
        {accessMethod === 'pppoe' && (
          <div className="space-y-4 border-l-2 border-brand-500 pl-4 py-1.5 mt-2 bg-brand-500/5 rounded-r-lg pr-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-medium text-foreground">Usuario PPPoE *</label>
                  <button type="button" onClick={fillUsername} className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-400 hover:text-brand-300">
                    <Wand2 className="w-3 h-3" /> Sugerir
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="juan.perez"
                  {...register('ppp_username')}
                  className="input-field font-mono"
                />
                {errors.ppp_username && <p className="text-xs text-destructive mt-1">{errors.ppp_username.message}</p>}
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-medium text-foreground">Contraseña PPPoE *</label>
                  <button type="button" onClick={fillPassword} className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-400 hover:text-brand-300">
                    <Wand2 className="w-3 h-3" /> Generar
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="p4ssw0rd"
                  {...register('ppp_password')}
                  className="input-field font-mono"
                />
                {errors.ppp_password && <p className="text-xs text-destructive mt-1">{errors.ppp_password.message}</p>}
              </div>
            </div>
            <button type="button" onClick={copyCredentials} className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground">
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiado' : 'Copiar usuario y contraseña'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
