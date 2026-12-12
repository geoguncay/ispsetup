import { Wifi, Wand2, Copy, Check } from 'lucide-react'
import { useState } from 'react'
import type { ClientFormCtx } from '../useClientForm'
import { generatePassword, suggestPppoeUsername } from '../credentials'


/** Paso 2: medio, router y método de IP (estática o PPPoE). */
export function StepConnection({ ctx }: { ctx: ClientFormCtx }) {
  const { errors, register, routers, setValue, watch } = ctx
  const [copied, setCopied] = useState(false)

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
        {/* Medio físico, Router y Método de asignación de IP */}
        <div>
          <label className="block text-sm font-medium text-foreground mb-1.5">Medio de conexión *</label>
          <select {...register('medium')} className="input-field cursor-pointer font-sans">
            <option value="" disabled>Seleccione el medio…</option>
            <option value="radio">Radioenlace (WISP)</option>
            <option value="fiber">Fibra óptica (GPON)</option>
            <option value="unspecified" hidden>Sin especificar</option>
          </select>
          {errors.medium && <p className="text-xs text-destructive mt-1">{errors.medium.message}</p>}
          {watch('medium') === 'unspecified' && !errors.medium && (
            <p className="text-xs text-amber-500 mt-1">
              Medio sin especificar — selecciona radioenlace o fibra para completar el registro.
            </p>
          )}
        </div>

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
        {watch('access_method') === 'static' && (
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
        {watch('access_method') === 'pppoe' && (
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
