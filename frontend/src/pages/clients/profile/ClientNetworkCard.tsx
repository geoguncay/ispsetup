import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Wifi, Eye, EyeOff, AlertTriangle, Radio } from 'lucide-react'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import { InfoRow } from './InfoRow'
import { ConnectionDot } from '../ConnectionDot'
import {
  connectionState, CONNECTION_LABELS, SOURCE_LABELS, formatJitter, formatLatency, jitterTone, timeAgo,
  type ClientConnectionStatus,
} from '../connectionStatus'

const JITTER_TONES = { good: 'text-emerald-400', warn: 'text-amber-400', bad: 'text-rose-400', none: 'text-muted-foreground' }

/** Filas del estado de conexión medido desde el router. */
function ConnectionRows({ status, expectedMac, registeredIp }: { status: ClientConnectionStatus | null; expectedMac?: string | null; registeredIp?: string | null }) {
  if (!status) {
    return <InfoRow label="Estado" value={<span className="text-muted-foreground font-normal">Aún sin datos del router</span>} />
  }
  const state = connectionState(status)
  return (
    <>
      <InfoRow
        label="Estado"
        value={
          <span className="inline-flex items-center gap-2">
            {state === 'online' && status.source && (
              <span className="font-normal text-muted-foreground">({SOURCE_LABELS[status.source]})</span>
            )}
            <ConnectionDot status={status} />            
            {CONNECTION_LABELS[state]}

          </span>
        }
      />
      {state !== 'online' && (
        <InfoRow
          label="Visto por última vez"
          value={status.last_seen_at ? timeAgo(status.last_seen_at) : 'Nunca'}
        />
      )}
      <InfoRow
        label="Latencia (ping)"
        value={
          <span title={status.last_ping_at ? `Medido ${timeAgo(status.last_ping_at)}` : undefined}>{formatLatency(status)}</span>
        }
        mono
      />
      <InfoRow
        label="Jitter"
        mono
        value={
          <span
            className={JITTER_TONES[jitterTone(status.jitter_ms)]}
            title="Variación de la latencia entre pings. Menos de 10 ms es bueno; más de 30 ms afecta llamadas y juegos."
          >
            {formatJitter(status.jitter_ms)}
          </span>
        }
      />
      {status.ip_detected && status.ip_detected !== registeredIp && <InfoRow label="IP detectada" value={status.ip_detected} mono />}
      {status.mac_detected && (
        <InfoRow
          label="MAC detectada"
          mono
          value={
            status.mac_mismatch ? (
              <span
                className="inline-flex items-center gap-1.5 text-amber-400"
                title={`No coincide con la MAC registrada${expectedMac ? ` (${expectedMac})` : ''}: posible cambio de equipo o clonación`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                {status.mac_detected}
              </span>
            ) : status.mac_detected
          }
        />
      )}
    </>
  )
}

/** Conectividad y red: medio, router, sitio y credenciales (la contraseña PPPoE se oculta por defecto). */
export function ClientNetworkCard({ client }: { client: any }) {
  const [showPassword, setShowPassword] = useState(false)
  const password: string | undefined = client.pppoe_secret?.ppp_password
  const { data: deviceModules } = useQuery({
    queryKey: ['device-modules-settings'],
    queryFn: getDeviceModulesSettings,
    staleTime: 60 * 1000,
  })

  return (
    <div className="glass-card p-5 space-y-4">
      <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider flex items-center gap-1.5 pb-2 border-b border-border/30">
        <Wifi className="w-3.5 h-3.5" /> Conectividad y Red
      </h3>
      <div className="space-y-1 text-xs">
        <InfoRow
          label="Medio"
          value={client.medium === 'radio' ? 'Radioenlace' : client.medium === 'fiber' ? 'Fibra óptica' : '—'}
        />
        <InfoRow label="Asignación de IP" value={client.access_method === 'static' ? 'IP Estática' : 'PPPoE'} />
        <InfoRow label="Router" value={client.router_name ?? '—'} />
        {(client.medium === 'radio' || client.access_point_name) && (
          <InfoRow
            label="Punto de acceso (AP)"
            value={
              client.access_point_id && client.access_point_name ? (
                deviceModules?.devices_aps_enabled ? (
                  <Link
                    to={`/access-points/${client.access_point_id}`}
                    className="inline-flex items-center gap-1 text-orange-400 hover:underline font-semibold"
                  >
                    <Radio className="w-3 h-3" />
                    {client.access_point_name}
                  </Link>
                ) : (
                  <span className="inline-flex items-center gap-1 text-foreground">
                    <Radio className="w-3 h-3 text-orange-400" />
                    {client.access_point_name}
                  </span>
                )
              ) : (
                '—'
              )
            }
          />
        )}
        <ConnectionRows status={client.connection_status ?? null} expectedMac={client.static_ip?.mac} registeredIp={client.static_ip?.ip} />
        <InfoRow
          label="Sitio / Ubicación"
          value={
            client.site_name ? (
              <span className="inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded bg-brand-500/10 text-brand-400 border border-brand-500/20">
                {client.site_name}
              </span>
            ) : '—'
          }
        />

        {client.access_method === 'static' ? (
          <>
            <InfoRow label="IP WAN" value={client.static_ip?.ip ?? 'No asignada'} mono />
            {client.static_ip?.mac && <InfoRow label="MAC" value={client.static_ip.mac} mono />}
            <InfoRow label="Notas de IP" value={client.static_ip?.notes || '—'} last />
          </>
        ) : (
          <>
            <InfoRow label="Usuario PPPoE" value={client.pppoe_secret?.ppp_username ?? 'No configurado'} mono />
            <InfoRow
              label="Contraseña"
              last
              value={
                password ? (
                  <span className="inline-flex items-center gap-2">
                    <span className="font-mono">{showPassword ? password : '••••••••'}</span>
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="text-muted-foreground hover:text-foreground"
                      title={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </span>
                ) : 'No configurada'
              }
            />
          </>
        )}
      </div>
    </div>
  )
}
