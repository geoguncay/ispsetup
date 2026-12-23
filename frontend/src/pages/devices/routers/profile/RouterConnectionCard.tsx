import type { RouterRead } from '@/types/api'
import { Server, Network, Settings2, Sliders } from 'lucide-react'
import { formatUptime } from '@/lib/utils'
import { AccessTypeBadge } from '@/pages/devices/shared/NetworkIdentityPanel'
import { SECURITY_MODE_LABELS, TRAFFIC_ACCOUNTING_LABELS, SPEED_CONTROL_LABELS } from './labels'

interface RouterConnectionCardProps {
  router: RouterRead
  isAdmin?: boolean
  onOpenSettings?: () => void
  onEditTopology?: () => void
}

/** Datos de conexión del router y, debajo, su configuración operativa (seguridad, registro de tráfico y control de velocidad). */
export function RouterConnectionCard({ router, isAdmin = false, onOpenSettings, onEditTopology }: RouterConnectionCardProps) {
  const settings = [
    { label: 'Seguridad', value: SECURITY_MODE_LABELS[router.security_mode] ?? 'Pendiente', icon: Settings2 },
    { label: 'Registro de tráfico', value: TRAFFIC_ACCOUNTING_LABELS[router.traffic_accounting] ?? 'Pendiente', icon: Network },
    { label: 'Control de velocidad', value: SPEED_CONTROL_LABELS[router.speed_control_type] ?? 'Pendiente', icon: Sliders },
  ]

  return (
          <div className="glass-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 text-brand-400 font-semibold text-sm border-b border-border/40 pb-2">
              <div className="flex items-center gap-2">
                <Server className="w-4.5 h-4.5" />
                <span>Información de Conexión</span>
              </div>
              {isAdmin && onEditTopology && (
                <button
                  type="button"
                  onClick={onEditTopology}
                  className="text-xs font-medium text-brand-400 hover:underline"
                >
                  Ficha y topología
                </button>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <span className="block text-xs text-muted-foreground">IP / Host de gestión (API)</span>
                <div className="flex flex-wrap items-center gap-2 mt-0.5">
                  <code className="text-sm font-mono text-foreground font-semibold">
                    {router.ip}:{router.api_port}
                  </code>
                  <AccessTypeBadge type={router.effective_access_type ?? router.access_type} />
                </div>
              </div>

              {router.effective_lan_ip && (
                <div>
                  <span className="block text-xs text-muted-foreground">
                    IP LAN principal {router.lan_ip ? '(manual)' : '(automática)'}
                  </span>
                  <code className="text-sm font-mono text-foreground font-semibold">
                    {router.effective_lan_ip}
                  </code>
                </div>
              )}

              <div>
                <span className="block text-xs text-muted-foreground">Usuario API</span>
                <span className="text-sm text-foreground font-medium">{router.api_username}</span>
              </div>

              {router.zerotier_node_id && (
                <div>
                  <span className="block text-xs text-muted-foreground">ZeroTier</span>
                  <span
                    className={`text-sm font-medium flex items-center gap-1.5 ${
                      router.zerotier_online === false
                        ? 'text-amber-400'
                        : router.zerotier_online === true
                          ? 'text-emerald-400'
                          : 'text-foreground'
                    }`}
                  >
                    <Network className="w-3.5 h-3.5" />
                    {router.zerotier_node_id}
                    {router.zerotier_online === false && ' · nodo sin reportar'}
                    {router.zerotier_online === true && ' · nodo en línea'}
                  </span>
                  {router.status === 'tunnel_down' && (
                    <span className="mt-1 block text-xs text-amber-400/90">
                      El túnel ZeroTier está caído: RouterOS podría seguir operativo. Revisa
                      enlace y energía del sitio.
                    </span>
                  )}
                </div>
              )}

              {router.uptime && (
                <div>
                  <span className="block text-xs text-muted-foreground">Tiempo Activo (Uptime)</span>
                  <span className="text-sm text-foreground font-medium">{formatUptime(router.uptime)}</span>
                </div>
              )}
            </div>

            <div className="space-y-3 border-t border-border/40 pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Ajustes operativos (opcional)
                </span>
                {isAdmin && onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="text-xs font-medium text-brand-400 hover:underline"
                  >
                    {router.settings_configured ? 'Editar ajustes' : 'Configurar'}
                  </button>
                )}
              </div>
              {router.settings_configured === true ? (
                settings.map((setting) => {
                  const Icon = setting.icon
                  return (
                    <div key={setting.label} className="flex min-w-0 items-center gap-2.5">
                      <div className="rounded-lg bg-brand-500/10 p-2 text-brand-400">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{setting.label}</span>
                        <span className="block truncate text-xs font-semibold text-foreground" title={setting.value}>{setting.value}</span>
                      </div>
                    </div>
                  )
                })
              ) : (
                <p className="text-xs text-muted-foreground">
                  Sin ajustes adicionales aplicados. Puedes configurarlos cuando necesites automatizar colas, listas o modos de tráfico en MikroTik.
                </p>
              )}
            </div>
          </div>
  )
}
