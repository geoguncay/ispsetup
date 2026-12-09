import { useState } from 'react'
import { Wifi, Eye, EyeOff } from 'lucide-react'
import { InfoRow } from './InfoRow'

/** Conectividad y red: medio, router, sitio y credenciales (la contraseña PPPoE se oculta por defecto). */
export function ClientNetworkCard({ client }: { client: any }) {
  const [showPassword, setShowPassword] = useState(false)
  const password: string | undefined = client.pppoe_secret?.ppp_password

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
