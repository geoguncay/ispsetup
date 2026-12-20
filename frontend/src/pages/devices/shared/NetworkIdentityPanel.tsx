/**
 * Panel compartido de Ficha de Red (Router y Balanceador):
 * Muestra la separación entre IP/Host de gestión (API/VPN) y la huella de red real
 * descubierta en RouterOS, y permite elegir la IP LAN principal (automática o manual)
 * y el tipo de acceso sin tocar reglas ni scripts en el equipo.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2, Network, Plug, RefreshCw, Save, ShieldCheck, Waypoints } from 'lucide-react'
import api from '@/services/api'

export type AccessType = 'direct' | 'zerotier' | 'wireguard' | 'vpn'

export interface NetworkAddressEntry {
  address: string
  ip: string
  network: string
  interface: string
  kind: 'lan' | 'wan' | 'transit' | 'vpn'
}

export interface NetworkFingerprint {
  ros_identity?: string | null
  serial_number?: string | null
  macs?: string[]
  addresses?: NetworkAddressEntry[]
  management_interface?: string | null
  detected_access_type?: AccessType | null
  updated_at?: string | null
}

export interface LanCandidate {
  ip: string
  address: string
  interface: string
  kind: string
}

export const ACCESS_TYPE_LABEL: Record<AccessType, string> = {
  zerotier: 'ZeroTier',
  wireguard: 'WireGuard',
  vpn: 'VPN',
  direct: 'Directa',
}

const ACCESS_TYPE_CLASS: Record<AccessType, string> = {
  zerotier: 'border-sky-400/40 bg-sky-500/15 text-sky-300',
  wireguard: 'border-indigo-400/40 bg-indigo-500/15 text-indigo-300',
  vpn: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
  direct: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
}

const ADDR_KIND_CLASS: Record<NetworkAddressEntry['kind'], string> = {
  lan: 'border-violet-400/40 bg-violet-500/10 text-violet-300',
  wan: 'border-brand-400/40 bg-brand-500/10 text-brand-300',
  transit: 'border-cyan-400/40 bg-cyan-500/10 text-cyan-300',
  vpn: 'border-amber-400/40 bg-amber-500/10 text-amber-300',
}

const ADDR_KIND_LABEL: Record<NetworkAddressEntry['kind'], string> = {
  lan: 'LAN',
  wan: 'WAN',
  transit: 'Tránsito',
  vpn: 'VPN',
}

export function AccessTypeBadge({ type, className = '' }: { type?: string | null; className?: string }) {
  if (!type || !(type in ACCESS_TYPE_LABEL)) return null
  const typed = type as AccessType
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${ACCESS_TYPE_CLASS[typed]} ${className}`}
    >
      {ACCESS_TYPE_LABEL[typed]}
    </span>
  )
}

export interface NetworkIdentityDevice {
  id: string
  name: string
  ip: string
  api_port: number
  zerotier_node_id?: string | null
  access_type?: string | null
  lan_ip?: string | null
  effective_lan_ip?: string | null
  effective_access_type?: string | null
  alert_notifications?: boolean
  network_fingerprint?: NetworkFingerprint | null
}

interface NetworkIdentityPanelProps {
  kind: 'router' | 'load_balancer'
  device: NetworkIdentityDevice
  isAdmin: boolean
  onUpdated?: () => void
  onIdentitySaved?: (values: { lan_ip: string | null; access_type: string | null }) => void
}

const CUSTOM_SENTINEL = '__custom__'

export function NetworkIdentityPanel({ kind, device, isAdmin, onUpdated, onIdentitySaved }: NetworkIdentityPanelProps) {
  const queryClient = useQueryClient()
  const basePath = kind === 'router' ? `/routers/${device.id}` : `/load-balancers/${device.id}`
  const fp = device.network_fingerprint ?? null

  const lanCandidates = (fp?.addresses ?? []).filter((a) => a.kind === 'lan' || a.kind === 'transit')
  const candidateIps = new Set(lanCandidates.map((c) => c.ip))

  const initialLanSelection = !device.lan_ip
    ? ''
    : candidateIps.has(device.lan_ip)
      ? device.lan_ip
      : CUSTOM_SENTINEL

  const [lanSelect, setLanSelect] = useState<string>(initialLanSelection)
  const [customLanIp, setCustomLanIp] = useState<string>(
    device.lan_ip && !candidateIps.has(device.lan_ip) ? device.lan_ip : '',
  )
  const [accessType, setAccessType] = useState<string>(device.access_type ?? '')
  const [savedFeedback, setSavedFeedback] = useState(false)

  const invalidate = () => {
    if (kind === 'router') {
      queryClient.invalidateQueries({ queryKey: ['router', device.id] })
      queryClient.invalidateQueries({ queryKey: ['routers'] })
      queryClient.invalidateQueries({ queryKey: ['router-topology', device.id] })
    } else {
      queryClient.invalidateQueries({ queryKey: ['load-balancer', device.id] })
      queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
      queryClient.invalidateQueries({ queryKey: ['load-balancer-overview', device.id] })
    }
    onUpdated?.()
  }

  const resolvedLanIp = lanSelect === CUSTOM_SENTINEL
    ? customLanIp.trim() || null
    : lanSelect || null

  const isDirty =
    resolvedLanIp !== (device.lan_ip ?? null) ||
    (accessType || null) !== (device.access_type ?? null)

  const saveIdentity = useMutation({
    mutationFn: async () => {
      await api.put(`${basePath}/network-identity`, {
        lan_ip: resolvedLanIp,
        access_type: accessType || null,
      })
    },
    onSuccess: () => {
      setSavedFeedback(true)
      setTimeout(() => setSavedFeedback(false), 2500)
      onIdentitySaved?.({ lan_ip: resolvedLanIp, access_type: accessType || null })
      invalidate()
    },
  })

  const refreshFingerprint = useMutation({
    mutationFn: async () => {
      await api.post(`${basePath}/refresh-network`)
    },
    onSuccess: invalidate,
  })

  const saveError = (saveIdentity.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail
  const refreshError = (refreshFingerprint.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail
  const effectiveAccess = device.effective_access_type ?? fp?.detected_access_type ?? null

  return (
    <div className="glass-card space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-brand-400" />
          <h3 className="text-sm font-semibold text-foreground">Ficha de red e identidad</h3>
          <AccessTypeBadge type={effectiveAccess} />
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => refreshFingerprint.mutate()}
            disabled={refreshFingerprint.isPending}
            className="btn-secondary px-3 py-1.5 text-xs"
          >
            {refreshFingerprint.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Actualizar huella
          </button>
        )}
      </div>

      {/* Resumen de gestión vs identidad física */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
          <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">Gestión API (ISPSETUP)</span>
          <div className="mt-1 font-mono font-semibold text-foreground">{device.ip}:{device.api_port}</div>
          {fp?.management_interface && (
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Interfaz: <span className="font-mono text-foreground">{fp.management_interface}</span>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
          <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">IP LAN principal</span>
          <div className="mt-1 font-mono font-semibold text-foreground">
            {device.effective_lan_ip ?? 'Sin detectar'}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {device.lan_ip ? 'Manual' : 'Automática'}
          </div>
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
          <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">Identidad RouterOS</span>
          <div className="mt-1 font-mono font-semibold text-foreground truncate" title={fp?.ros_identity ?? undefined}>
            {fp?.ros_identity ?? '—'}
          </div>
          {fp?.serial_number && (
            <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">S/N: {fp.serial_number}</div>
          )}
        </div>

        <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
          <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">Huella física</span>
          <div className="mt-1 font-semibold text-foreground">
            {fp?.macs?.length ? `${fp.macs.length} MAC${fp.macs.length === 1 ? '' : 's'} física${fp.macs.length === 1 ? '' : 's'}` : 'Sin sincronizar'}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {(fp?.addresses?.length ?? 0)} IP{(fp?.addresses?.length ?? 0) === 1 ? '' : 's'} locales
          </div>
        </div>
      </div>

      {/* Direcciones locales descubiertas */}
      {fp && (fp.addresses?.length ?? 0) > 0 && (
        <div className="space-y-2">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Direcciones descubiertas en RouterOS
          </span>
          <div className="flex flex-wrap gap-2">
            {fp.addresses!.map((entry) => (
              <div
                key={`${entry.interface}-${entry.address}`}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${ADDR_KIND_CLASS[entry.kind]}`}
              >
                <span className="text-[10px] font-semibold uppercase">{ADDR_KIND_LABEL[entry.kind]}</span>
                <span className="font-mono font-semibold">{entry.address}</span>
                <span className="font-mono text-[10px] opacity-80">({entry.interface})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Selector de IP LAN principal y tipo de acceso */}
      {isAdmin && (
        <div className="grid grid-cols-1 gap-3 border-t border-border/40 pt-4 sm:grid-cols-3 sm:items-end">
          <div>
            <label className="mb-1 block text-xs font-medium text-foreground flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-brand-400" />
              IP LAN principal
            </label>
            <select
              value={lanSelect}
              onChange={(e) => { setLanSelect(e.target.value); saveIdentity.reset() }}
              className="input-field py-1.5 text-xs cursor-pointer"
            >
              <option value="">
                Automática{!device.lan_ip && device.effective_lan_ip ? ` (${device.effective_lan_ip})` : ''}
              </option>
              {lanCandidates.map((c) => (
                <option key={`${c.interface}-${c.ip}`} value={c.ip}>
                  {c.ip} · {c.interface} ({c.kind === 'transit' ? 'Tránsito' : 'LAN'})
                </option>
              ))}
              <option value={CUSTOM_SENTINEL}>Otra IP manual…</option>
            </select>
            {lanSelect === CUSTOM_SENTINEL && (
              <input
                type="text"
                value={customLanIp}
                onChange={(e) => { setCustomLanIp(e.target.value); saveIdentity.reset() }}
                placeholder="192.168.10.1"
                className="input-field mt-1.5 py-1.5 font-mono text-xs"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-foreground">Tipo de acceso API</label>
            <select
              value={accessType}
              onChange={(e) => { setAccessType(e.target.value); saveIdentity.reset() }}
              className="input-field py-1.5 text-xs cursor-pointer"
            >
              <option value="">
                Automático{fp?.detected_access_type ? ` (${ACCESS_TYPE_LABEL[fp.detected_access_type]})` : ''}
              </option>
              <option value="zerotier">ZeroTier (VPN)</option>
              <option value="wireguard">WireGuard (VPN)</option>
              <option value="vpn">Otra VPN / Túnel</option>
              <option value="direct">Acceso directo (LAN / WAN)</option>
            </select>
          </div>

          <div className="flex items-center gap-2 sm:justify-end">
            <button
              type="button"
              onClick={() => saveIdentity.mutate()}
              disabled={saveIdentity.isPending || !isDirty}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              {saveIdentity.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedFeedback ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {savedFeedback ? 'Guardado' : 'Guardar red'}
            </button>
          </div>
        </div>
      )}

      {(saveError || refreshError) && (
        <p className="text-xs text-destructive">{saveError ?? refreshError}</p>
      )}
    </div>
  )
}

export interface DraftNetworkIdentityProps {
  kind: 'router' | 'load_balancer'
  ip: string
  apiPort: number
  lanIp: string | null | undefined
  accessType: string | null | undefined
  onLanIpChange: (lanIp: string) => void
  onAccessTypeChange: (accessType: AccessType | null) => void
  isTesting: boolean
  onRunTest: () => void
  testResult?: {
    success: boolean
    ros_identity?: string | null
    management_interface?: string | null
    detected_access_type?: string | null
    lan_candidates?: LanCandidate[]
  } | null
}

/** Ficha de red previa al registro: permite definir IP LAN principal y tipo de acceso antes de crear el equipo. */
export function DraftNetworkIdentityPanel({
  kind,
  ip,
  apiPort,
  lanIp,
  accessType,
  onLanIpChange,
  onAccessTypeChange,
  isTesting,
  onRunTest,
  testResult,
}: DraftNetworkIdentityProps) {
  const candidates = testResult?.lan_candidates ?? []
  const candidateIps = new Set(candidates.map((c) => c.ip))
  const [customMode, setCustomMode] = useState(Boolean(lanIp && !candidateIps.has(lanIp)))

  const selectValue = customMode
    ? CUSTOM_SENTINEL
    : lanIp && candidateIps.has(lanIp)
      ? lanIp
      : ''

  const effectiveAccess = accessType || testResult?.detected_access_type || null
  const labelKind = kind === 'router' ? 'router' : 'balanceador'

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="glass-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-brand-400" />
            <h3 className="text-sm font-semibold text-foreground">Ficha de red e identidad</h3>
            <AccessTypeBadge type={effectiveAccess} />
          </div>
          <button
            type="button"
            onClick={onRunTest}
            disabled={isTesting}
            className="btn-secondary px-3 py-1.5 text-xs"
          >
            {isTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
            {isTesting ? 'Consultando…' : 'Detectar desde el equipo'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
            <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">Gestión API (ISPSETUP)</span>
            <div className="mt-1 font-mono font-semibold text-foreground">
              {ip ? `${ip}:${apiPort}` : 'Completa IP en Credenciales API'}
            </div>
            {testResult?.management_interface && (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                Interfaz: <span className="font-mono text-foreground">{testResult.management_interface}</span>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
            <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">IP LAN principal</span>
            <div className="mt-1 font-mono font-semibold text-foreground">
              {lanIp || candidates[0]?.ip || 'Automática al conectar'}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              {lanIp ? 'Manual' : 'Automática'}
            </div>
          </div>

          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
            <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">Identidad RouterOS</span>
            <div className="mt-1 font-mono font-semibold text-foreground truncate">
              {testResult?.ros_identity ?? '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              {testResult?.success ? 'Detectada por API' : 'Se lee al probar conexión o guardar'}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 border-t border-border/40 pt-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-foreground flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-brand-400" />
              IP LAN principal
            </label>
            <select
              value={selectValue}
              onChange={(e) => {
                const next = e.target.value
                if (next === CUSTOM_SENTINEL) {
                  setCustomMode(true)
                } else {
                  setCustomMode(false)
                  onLanIpChange(next)
                }
              }}
              className="input-field py-1.5 text-xs cursor-pointer"
            >
              <option value="">
                Automática{candidates[0] ? ` (${candidates[0].ip})` : ''}
              </option>
              {candidates.map((c) => (
                <option key={`${c.interface}-${c.ip}`} value={c.ip}>
                  {c.ip} · {c.interface} ({c.kind === 'transit' ? 'Tránsito' : 'LAN'})
                </option>
              ))}
              <option value={CUSTOM_SENTINEL}>Otra IP manual…</option>
            </select>
            {customMode && (
              <input
                type="text"
                value={lanIp ?? ''}
                onChange={(e) => onLanIpChange(e.target.value)}
                placeholder="192.168.10.1"
                className="input-field mt-1.5 py-1.5 font-mono text-xs"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-foreground">Tipo de acceso API</label>
            <select
              value={accessType ?? ''}
              onChange={(e) => onAccessTypeChange((e.target.value || null) as AccessType | null)}
              className="input-field py-1.5 text-xs cursor-pointer"
            >
              <option value="">
                Automático{testResult?.detected_access_type && testResult.detected_access_type in ACCESS_TYPE_LABEL
                  ? ` (${ACCESS_TYPE_LABEL[testResult.detected_access_type as AccessType]})`
                  : ''}
              </option>
              <option value="zerotier">ZeroTier (VPN)</option>
              <option value="wireguard">WireGuard (VPN)</option>
              <option value="vpn">Otra VPN / Túnel</option>
              <option value="direct">Acceso directo (LAN / WAN)</option>
            </select>
          </div>
        </div>
      </div>

      <div className="glass-card p-8 text-center space-y-2">
        <Waypoints className="mx-auto h-8 w-8 text-brand-400/60" />
        <h4 className="text-sm font-semibold text-foreground">Topología del {labelKind}</h4>
        <p className="mx-auto max-w-md text-xs text-muted-foreground leading-relaxed">
          Una vez que agregues el {labelKind}, aquí mismo podrás inspeccionar sus salidas WAN, redes locales, puertos físicos y enlaces con otros equipos.
        </p>
      </div>
    </div>
  )
}
