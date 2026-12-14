/**
 * Asistente "Balancear": único lugar donde se cambia la configuración de red y balanceo.
 * Una sola pantalla con todas las secciones. Aplicar requiere un equipo RouterOS 7 en línea y una
 * vista previa sin errores; sin eso solo se puede guardar.
 */
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Bell, CheckCircle2, Loader2, Shuffle, Waypoints, X, XCircle } from 'lucide-react'
import api from '@/services/api'
import { NetworkIdentityPanel } from '@/pages/devices/shared/NetworkIdentityPanel'
import { DeviceAlertsPanel } from '@/pages/devices/shared/DeviceAlertsPanel'
import type { ApplyResult, LbInterface, LoadBalancer } from '../types'
import { TopologyTab } from '../tabs/TopologyTab'
import { BalancingSection, DeviceSection, LanSection, RoutesSection, WanSection } from './WizardSteps'
import {
  OFFLINE_DEVICE, apiErrorMessage, formError, initialForm, toPayload, type DeviceState, type WizardForm,
} from './wizardState'

interface Preview {
  script: string
  errors: string[]
  warnings: string[]
}

export function BalanceWizard({
  lb,
  interfaces = [],
  initialTab = 'balancing',
  onClose,
}: {
  lb: LoadBalancer
  interfaces?: LbInterface[]
  initialTab?: 'balancing' | 'topology' | 'alerts'
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [wizardTab, setWizardTab] = useState<'balancing' | 'topology' | 'alerts'>(initialTab)
  const [edited, setEdited] = useState<WizardForm | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Se lee el equipo cada vez que se abre: no se reutiliza una lectura anterior.
  const state = useQuery<DeviceState>({
    queryKey: ['load-balancer-device-state', lb.id],
    queryFn: async () => (await api.get(`/load-balancers/${lb.id}/device-state`, { timeout: 45_000 })).data,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  // Sin conexión se trabaja con un estado vacío: se puede editar y guardar, no aplicar.
  const device = state.data ?? (state.isError ? OFFLINE_DEVICE : undefined)
  const online = !!state.data
  const applicable = online && !!state.data?.supported
  const form = edited ?? (device ? initialForm(lb, device) : null)

  const preview = useMutation({
    mutationFn: async (current: WizardForm) =>
      (await api.post(`/load-balancers/${lb.id}/preview`, toPayload(current), { timeout: 45_000 })).data as Preview,
  })

  const refresh = () => {
    for (const key of ['load-balancer', 'load-balancer-script-runs', 'load-balancer-port-events', 'load-balancer-lan-details']) {
      queryClient.invalidateQueries({ queryKey: [key, lb.id] })
    }
  }

  const save = useMutation({
    mutationFn: async ({ current, apply }: { current: WizardForm; apply: boolean }): Promise<ApplyResult | null> => {
      await api.put(`/load-balancers/${lb.id}/config`, toPayload(current))
      if (!apply) return null
      // Aplicar espera a los clientes DHCP y vuelve a conectar: tarda más que una petición normal.
      return (await api.post(`/load-balancers/${lb.id}/apply-template`, undefined, { timeout: 120_000 })).data
    },
    onSuccess: (result) => { if (!result) onClose() },
    onError: (err) => setError(apiErrorMessage(err, 'No se pudo completar la operación. Revisa el historial antes de reintentar.')),
    onSettled: refresh,
  })

  const result = save.data
  const busy = save.isPending || preview.isPending

  /** Valida el formulario; devuelve false y muestra el problema si falta algo. */
  const validate = (current: WizardForm) => {
    const problem = formError(current)
    setError(problem)
    return !problem
  }

  const update = (changes: Partial<WizardForm>) => {
    if (!form) return
    setEdited({ ...form, ...changes })
    // La vista previa y el resultado dejan de corresponder a lo que se ve.
    setError(null)
    preview.reset()
    save.reset()
  }

  const handlePreview = () => { if (form && validate(form)) preview.mutate(form) }
  const handleSave = () => { if (form && validate(form)) save.mutate({ current: form, apply: false }) }

  const canApply = applicable && !!preview.data && preview.data.errors.length === 0
  const handleApply = () => {
    if (!form || !confirm('Esto cambiará la red, el firewall y las rutas del equipo. ¿Continuar?')) return
    setError(null)
    save.mutate({ current: form, apply: true })
  }

  const sectionProps = form && device ? { form, device, update } : null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div role="dialog" aria-label="Asistente de balanceo" className="glass-card w-full max-w-6xl mx-4 h-5/6 flex flex-col overflow-hidden animate-fade-in">
        <div className="flex items-center justify-between p-5 border-b border-border shrink-0">
          <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Shuffle className="w-4.5 h-4.5 text-brand-400" />
            Ajustes · {lb.name}
          </h2>
          <button type="button" onClick={onClose} disabled={save.isPending} title="Cerrar" className="text-muted-foreground hover:text-foreground disabled:opacity-40">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Pestañas internas de Ajustes: Configuración y Balanceo | Ficha y Topología */}
        <div className="border-b border-border bg-secondary/10 shrink-0 px-5">
          <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Secciones de ajustes del balanceador">
            <button
              type="button"
              role="tab"
              aria-selected={wizardTab === 'balancing'}
              onClick={() => setWizardTab('balancing')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                wizardTab === 'balancing'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Shuffle className="w-3.5 h-3.5" />
              Configuración y Balanceo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={wizardTab === 'topology'}
              onClick={() => setWizardTab('topology')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                wizardTab === 'topology'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Waypoints className="w-3.5 h-3.5" />
              Ficha y Topología
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={wizardTab === 'alerts'}
              onClick={() => setWizardTab('alerts')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                wizardTab === 'alerts'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              Alertas
            </button>
          </div>
        </div>

        {wizardTab === 'topology' ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <NetworkIdentityPanel kind="load_balancer" device={lb} isAdmin />
              <TopologyTab lb={lb} interfaces={interfaces} />
            </div>
            <div className="flex justify-end border-t border-border/50 p-5 shrink-0">
              <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
            </div>
          </>
        ) : wizardTab === 'alerts' ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <DeviceAlertsPanel
                key={`${lb.id}:${lb.alert_notifications}:${JSON.stringify(lb.alert_config ?? {})}`}
                kind="load_balancer"
                device={lb}
                isAdmin
              />
            </div>
            <div className="flex justify-end border-t border-border/50 p-5 shrink-0">
              <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
            </div>
          </>
        ) : (
        <>
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {state.isLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /> Leyendo la configuración del equipo...
            </p>
          )}
          {state.isError && (
            <Notice>
              {apiErrorMessage(state.error, 'No se pudo consultar el balanceador')}. Sin conexión solo puedes guardar la configuración.
              <button type="button" onClick={() => state.refetch()} className="btn-secondary text-xs py-1 px-2.5 ml-2">
                {state.isFetching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Reintentar
              </button>
            </Notice>
          )}
          {online && !state.data?.supported && (
            <Notice>El equipo no usa RouterOS 7: solo puedes guardar la configuración.</Notice>
          )}

          {sectionProps && (
            <>
              <Section title="Equipo"><DeviceSection device={sectionProps.device} /></Section>
              <Section title="Proveedores (WAN)"><WanSection {...sectionProps} /></Section>
              <Section title="Redes (LAN)"><LanSection {...sectionProps} /></Section>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Section title="Balanceo"><BalancingSection {...sectionProps} /></Section>
                <Section title="Rutas a otro MikroTik"><RoutesSection {...sectionProps} /></Section>
              </div>
            </>
          )}

          {preview.isError && <p className="text-sm text-destructive">{apiErrorMessage(preview.error, 'No se pudo generar la vista previa')}</p>}
          {preview.data && !result && (
            <Section title="Vista previa">
              <Messages icon={XCircle} className="text-destructive" items={preview.data.errors} />
              <Messages icon={AlertTriangle} className="text-amber-400" items={preview.data.warnings} />
              {preview.data.script && (
                <pre className="text-xs font-mono bg-black/30 p-3 rounded border border-border/50 max-h-72 overflow-auto whitespace-pre-wrap">{preview.data.script}</pre>
              )}
              <p className="text-xs text-muted-foreground">
                Al aplicar, el equipo programa una reversión automática a los 3 minutos, que se cancela si ISPSETUP logra volver a conectar.
                La reversión no recupera un balanceo anterior.
              </p>
            </Section>
          )}

          {result && (
            <div className="space-y-3">
              <p className={`flex items-center gap-2 text-sm font-semibold ${result.success ? 'text-emerald-400' : 'text-destructive'}`}>
                {result.success ? <CheckCircle2 className="w-5 h-5" /> : <XCircle className="w-5 h-5" />}
                {result.message}
              </p>
              {result.output && <pre className="text-xs font-mono text-destructive bg-black/30 p-3 rounded border border-border/50 whitespace-pre-wrap">{result.output}</pre>}
            </div>
          )}
        </div>

        {/* El error queda fuera del área con scroll para que siempre se vea. */}
        {error && <p role="alert" className="px-5 py-2 text-sm text-destructive border-t border-border/50">{error}</p>}

        <div className="flex flex-wrap justify-end gap-3 border-t border-border/50 p-5">
          {result?.success ? (
            <button type="button" onClick={onClose} className="btn-primary">Cerrar</button>
          ) : (
            <>
              {applicable && (
                <button type="button" onClick={handlePreview} disabled={busy} className="btn-secondary mr-auto">
                  {preview.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                  Vista previa
                </button>
              )}
              <button type="button" onClick={handleSave} disabled={busy || !form} className={applicable ? 'btn-secondary' : 'btn-primary'}>
                {save.isPending && !applicable && <Loader2 className="w-4 h-4 animate-spin" />}
                Guardar
              </button>
              {applicable && (
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={busy || !canApply}
                  title={canApply ? undefined : 'Genera una vista previa sin errores antes de aplicar'}
                  className="btn-primary"
                >
                  {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                  Guardar y aplicar
                </button>
              )}
            </>
          )}
        </div>
        </>
        )}
      </div>
    </div>,
    document.body
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 pb-2 border-b border-border/40 last:border-b-0">
      <h3 className="text-sm font-semibold text-brand-400">{title}</h3>
      {children}
    </section>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">{children}</div>
}

function Messages({ icon: Icon, className, items }: { icon: typeof XCircle; className: string; items: string[] }) {
  if (items.length === 0) return null
  return (
    <ul className={`space-y-1 text-xs ${className}`}>
      {items.map((item) => (
        <li key={item} className="flex gap-2"><Icon className="w-3.5 h-3.5 shrink-0 mt-0.5" />{item}</li>
      ))}
    </ul>
  )
}
