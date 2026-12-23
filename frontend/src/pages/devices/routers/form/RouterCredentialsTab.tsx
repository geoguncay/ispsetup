/**
 * Pestaña Credenciales: conexión API, ZeroTier, interfaz WAN, capacidades y prueba de conexión.
 */
import { Loader2, CheckCircle2, XCircle, Plug, Eye, EyeOff, Key, Network } from 'lucide-react'
import { ApiOptionsFields } from '@/pages/devices/shared/ApiOptionsFields'
import { type ApiOptions } from '@/pages/devices/shared/apiOptions'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { formatLinkSpeed, type CapacityUnit } from '@/lib/capacity'
import type { DetectedInterface, RouterFormApi, TestResult } from './types'
import type { ZeroTierMember } from '@/services/zerotier'

interface RouterCredentialsTabProps {
  form: RouterFormApi
  isEdit: boolean
  ztConfigured: boolean
  ztMembers: ZeroTierMember[]
  isLoadingZtMembers: boolean
  showPassword: boolean
  setShowPassword: (value: boolean) => void
  apiOptions: ApiOptions
  handleApiOptions: (patch: Partial<ApiOptions>) => void
  detectedInterfaces: DetectedInterface[]
  applyWanSpeed: (name: string) => void
  downCapacity: string
  setDownCapacity: (value: string) => void
  downUnit: CapacityUnit
  setDownUnit: (unit: CapacityUnit) => void
  upCapacity: string
  setUpCapacity: (value: string) => void
  upUnit: CapacityUnit
  setUpUnit: (unit: CapacityUnit) => void
  handleTest: () => void
  isTesting: boolean
  testResult: TestResult | null
}

export function RouterCredentialsTab({ form, isEdit, ztConfigured, ztMembers, isLoadingZtMembers, showPassword, setShowPassword, apiOptions, handleApiOptions, detectedInterfaces, applyWanSpeed, downCapacity, setDownCapacity, downUnit, setDownUnit, upCapacity, setUpCapacity, upUnit, setUpUnit, handleTest, isTesting, testResult }: RouterCredentialsTabProps) {
  const { register, setValue, watch, errors } = form
  return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 py-2 animate-fade-in">
        {/* Columna Izquierda: CONEXIÓN */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider border-b border-border/60 pb-2">
            <Key className="w-4 h-4" /> Conexión
          </div>

          <div className="glass-card p-6 border border-border/60 space-y-4 bg-secondary/10">
            {/* Vínculo con nodo ZeroTier (opcional) */}
            {ztConfigured && (
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5 flex items-center gap-1.5">
                  <Network className="w-3.5 h-3.5 text-brand-400" />
                  Vincular con ZeroTier
                </label>
                <select
                  id="router-zerotier-node"
                  aria-label="Nodo ZeroTier a vincular"
                  value={watch('zerotier_node_id') ?? ''}
                  onChange={(e) => {
                    const nodeId = e.target.value || null
                    setValue('zerotier_node_id', nodeId)
                    if (nodeId) {
                      setValue('access_type', 'zerotier')
                    }
                    const member = ztMembers.find((m) => m.node_id === nodeId)
                    if (member?.ip_assignments?.[0]) {
                      setValue('ip', member.ip_assignments[0])
                    }
                  }}
                  disabled={isLoadingZtMembers}
                  className="input-field cursor-pointer font-sans text-sm"
                >
                  <option value="">Sin vincular</option>
                  {ztMembers.map((m) => (
                    <option key={m.node_id} value={m.node_id}>
                      {(m.name || m.node_id)} — {m.ip_assignments[0] || 'sin IP'} {m.online ? '(en línea)' : '(fuera de línea)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Host / IP y Puerto API */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-sm font-medium text-foreground mb-1.5 flex items-center gap-2">
                  <span>Host / IP (API) *</span>
                  <AccessTypeBadge type={watch('access_type') ?? (watch('zerotier_node_id') ? 'zerotier' : null)} />
                </label>
                <input
                  id="router-ip"
                  type="text"
                  placeholder="10.147.x.x o 192.168.88.1"
                  {...register('ip')}
                  className="input-field font-mono"
                />
                {errors.ip && (
                  <p className="text-xs text-destructive mt-1">{errors.ip.message}</p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5">Puerto API *</label>
                <input
                  id="router-port"
                  type="number"
                  {...register('api_port')}
                  className="input-field font-mono"
                />
                {errors.api_port && (
                  <p className="text-xs text-destructive mt-1">{errors.api_port.message}</p>
                )}
              </div>
            </div>

            {/* Usuario y contraseña */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5">
                  Usuario API *
                </label>
                <input
                  id="router-user"
                  type="text"
                  placeholder="admin"
                  {...register('api_username')}
                  className="input-field"
                />
                {errors.api_username && (
                  <p className="text-xs text-destructive mt-1">{errors.api_username.message}</p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5">
                  Contraseña API *
                </label>
                <div className="relative">
                  <input
                    id="router-password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder={isEdit ? 'Dejar vacío para mantener actual' : '••••••••'}
                    {...register('password_api')}
                    className="input-field pr-11"
                  />
                  <button
                    type="button"
                    id="toggle-router-password-visibility"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password_api && (
                  <p className="text-xs text-destructive mt-1">{errors.password_api.message}</p>
                )}
              </div>
            </div>

            <ApiOptionsFields values={apiOptions} onChange={handleApiOptions} />
          </div>
        </div>

        {/* Columna Derecha: RED y Prueba de conexión */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider border-b border-border/60 pb-2">
            <Network className="w-4 h-4" /> Red
          </div>

          <div className="glass-card p-6 border border-border/60 space-y-4 bg-secondary/10">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="router-default-wan" className="block text-sm font-medium text-foreground mb-1.5">
                  Default WAN Interface
                </label>
                {(() => {
                  const wanField = register('default_wan_interface')
                  const wanSpeed = detectedInterfaces.find((iface) => iface.name === watch('default_wan_interface')?.trim())?.speed_mbps
                  return (
                    <>
                      <input
                        id="router-default-wan"
                        type="text"
                        placeholder="ether1"
                        list="router-wan-options"
                        autoComplete="off"
                        {...wanField}
                        onChange={(e) => {
                          wanField.onChange(e)
                          applyWanSpeed(e.target.value)
                        }}
                        className="input-field font-mono"
                      />
                      <datalist id="router-wan-options">
                        {detectedInterfaces.map((iface) => (
                          <option key={iface.name} value={iface.name}>
                            {[iface.type, iface.speed_mbps ? formatLinkSpeed(iface.speed_mbps) : null].filter(Boolean).join(' · ')}
                          </option>
                        ))}
                      </datalist>
                      {wanSpeed ? (
                        <p className="mt-1 text-[11px] text-muted-foreground">Velocidad de enlace: {formatLinkSpeed(wanSpeed)}</p>
                      ) : null}
                    </>
                  )
                })()}
              </div>
              <div>
                <label htmlFor="router-ping-target" className="block text-sm font-medium text-foreground mb-1.5">
                  Ping Target
                </label>
                <input
                  id="router-ping-target"
                  type="text"
                  placeholder="1.1.1.1"
                  {...register('ping_target')}
                  className="input-field font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="router-download-capacity" className="block text-sm font-medium text-foreground mb-1.5">
                  Download Capacity
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="router-download-capacity"
                    type="number"
                    min="0"
                    step="any"
                    placeholder="1"
                    value={downCapacity}
                    onChange={(e) => setDownCapacity(e.target.value)}
                    className="input-field font-mono flex-1 min-w-0"
                  />
                  <div className="inline-flex shrink-0 rounded-lg border border-border bg-secondary/30 overflow-hidden" role="group" aria-label="Unidad de capacidad de descarga">
                    {(['Gbps', 'Mbps'] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={downUnit === unit}
                        onClick={() => setDownUnit(unit)}
                        className={`px-3 py-2 text-xs font-semibold transition-colors ${downUnit === unit
                          ? 'bg-brand-500 text-white'
                          : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {unit}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="router-upload-capacity" className="block text-sm font-medium text-foreground mb-1.5">
                  Upload Capacity
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="router-upload-capacity"
                    type="number"
                    min="0"
                    step="any"
                    placeholder="1"
                    value={upCapacity}
                    onChange={(e) => setUpCapacity(e.target.value)}
                    className="input-field font-mono flex-1 min-w-0"
                  />
                  <div className="inline-flex shrink-0 rounded-lg border border-border bg-secondary/30 overflow-hidden" role="group" aria-label="Unidad de capacidad de subida">
                    {(['Gbps', 'Mbps'] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={upUnit === unit}
                        onClick={() => setUpUnit(unit)}
                        className={`px-3 py-2 text-xs font-semibold transition-colors ${upUnit === unit
                          ? 'bg-brand-500 text-white'
                          : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {unit}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Panel de prueba de conexión */}
          <div className="border border-border rounded-xl p-5 space-y-4 bg-secondary/5">
            <div className="grid sm:grid-cols-3 gap-4 items-center">
              <div className="sm:col-span-2">
                <h4 className="text-sm font-medium text-foreground">Prueba de conexión API</h4>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Verifica que el puerto esté abierto y que las credenciales de acceso sean correctas.
                </p>
              </div>
              <button
                type="button"
                id="test-connection-btn"
                onClick={handleTest}
                disabled={isTesting}
                className="btn-primary text-xs py-1.5 px-4 shrink-0 justify-self-end"
              >
                {isTesting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plug className="w-3.5 h-3.5" />
                )}
                {isTesting ? 'Probando...' : 'Probar conexión'}
              </button>
            </div>

            {testResult && (
              <div
                className={`rounded-lg p-4 flex items-start gap-3.5 ${testResult.success
                  ? 'bg-emerald-500/10 border border-emerald-500/30'
                  : 'bg-destructive/10 border border-destructive/30'
                  }`}
              >
                {testResult.success ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-5 h-5 text-destructive flex-shrink-0 mt-0.5" />
                )}
                <div className="text-xs space-y-1.5 leading-relaxed">
                  <p className={`font-semibold ${testResult.success ? 'text-emerald-400' : 'text-destructive'}`}>
                    {testResult.message}
                  </p>
                  {testResult.ros_version && (
                    <div className="text-muted-foreground space-y-0.5">
                      <p><span className="font-semibold text-foreground">Versión RouterOS:</span> v{testResult.ros_version}</p>
                      <p><span className="font-semibold text-foreground">Tiempo encendido:</span> {testResult.uptime}</p>
                      {testResult.ros_identity && (
                        <p><span className="font-semibold text-foreground">Identidad:</span> <span className="font-mono">{testResult.ros_identity}</span></p>
                      )}
                      {testResult.management_interface && (
                        <p className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-foreground">Interfaz de acceso:</span>
                          <span className="font-mono">{testResult.management_interface}</span>
                          <AccessTypeBadge type={testResult.detected_access_type} />
                        </p>
                      )}
                    </div>
                  )}
                  {testResult.success && (testResult.lan_candidates?.length ?? 0) > 0 && (
                    <div className="pt-2 border-t border-emerald-500/20 space-y-1.5">
                      <label className="block text-[11px] font-medium text-foreground">
                        IP LAN principal (opcional · automática por defecto)
                      </label>
                      <select
                        value={watch('lan_ip') ?? ''}
                        onChange={(e) => setValue('lan_ip', e.target.value)}
                        className="input-field py-1 text-xs cursor-pointer"
                      >
                        <option value="">Automática ({testResult.lan_candidates![0].ip})</option>
                        {testResult.lan_candidates!.map((c) => (
                          <option key={`${c.interface}-${c.ip}`} value={c.ip}>
                            {c.ip} · {c.interface} ({c.kind === 'transit' ? 'Tránsito' : 'LAN'})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {testResult.error && (
                    <p className="text-muted-foreground font-mono bg-black/30 p-2 rounded border border-border/50 mt-1 max-w-full overflow-x-auto">
                      {testResult.error}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
  )
}
