import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Settings2, X, AlertTriangle, Waypoints, Bell } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import api from '@/services/api'
import { getSystemSettings } from '@/services/systemSettings'
import { NetworkIdentityPanel, type NetworkFingerprint } from '@/pages/devices/shared/NetworkIdentityPanel'
import { DeviceAlertsPanel, type DeviceAlertConfig } from '@/pages/devices/shared/DeviceAlertsPanel'
import { TopologyTab } from './profile/tabs/TopologyTab'
import type { InterfaceRates } from './profile/topologyTypes'
import { ResourceCombobox } from './ResourceCombobox'

const namedResource = z.string().trim().min(1, 'El nombre es obligatorio').max(160)
const resourceTemplate = namedResource.refine((value) => {
  try {
    const rendered = value
      .split('{client_name}').join('Cliente')
      .split('{plan_name}').join('Plan')
      .split('{ip}').join('192.0.2.1')
    return !/[{}]/.test(rendered)
  } catch {
    return false
  }
}, 'Solo se permiten {client_name}, {plan_name} e {ip}')
const settingsSchema = z.object({
  security_mode: z.enum(['none_api', 'ppp_api', 'ppp_static_api']),
  traffic_accounting: z.enum(['api', 'traffic_flow', 'queue_accounting', 'none']),
  speed_control_type: z.enum(['pcq_addresslist', 'simple_queues', 'dhcp_lease_dynamic', 'none']),
  resource_config: z.object({
    security: z.object({ suspend_list: namedResource, suspend_firewall_rule: z.boolean() }),
    traffic: z.object({}),
    speed_control: z.object({
      simple_queue_structure: z.enum(['parented', 'standalone']),
      parent_queue: namedResource,
      client_address_list: namedResource,
      client_queue_name_template: resourceTemplate,
      dhcp_comment_template: resourceTemplate,
      pcq_upload_type: namedResource,
      pcq_download_type: namedResource,
      upload_packet_mark: namedResource,
      download_packet_mark: namedResource,
      upload_queue_tree: namedResource,
      download_queue_tree: namedResource,
      upload_mangle_comment: namedResource,
      download_mangle_comment: namedResource,
    }),
  }),
})

type RouterSettingsForm = z.infer<typeof settingsSchema>

interface OperationProfile {
  key: string
  name: string
  description: string
  security_mode: RouterSettingsForm['security_mode']
  traffic_accounting: RouterSettingsForm['traffic_accounting']
  speed_control_type: RouterSettingsForm['speed_control_type']
  suspend_firewall_rule: boolean
}

interface RouterResources {
  address_lists: string[]
  queue_types: { name: string; kind: string | null }[]
  simple_queues: string[]
}

type ResourceKind = 'address_list' | 'simple_queue' | 'pcq_type'

interface Compatibility {
  profile: string | null
  valid: boolean
  errors: string[]
  warnings: string[]
}

const DEFAULT_RESOURCES: RouterSettingsForm['resource_config'] = {
  security: { suspend_list: 'Suspendidos', suspend_firewall_rule: false },
  traffic: {},
  speed_control: {
    simple_queue_structure: 'parented',
    parent_queue: 'Clientes',
    client_address_list: 'Clientes',
    client_queue_name_template: '{client_name}',
    dhcp_comment_template: '| {client_name}',
    pcq_upload_type: 'pcq_upload',
    pcq_download_type: 'pcq_download',
    upload_packet_mark: 'pcq_upload',
    download_packet_mark: 'pcq_download',
    upload_queue_tree: 'pcq_upload',
    download_queue_tree: 'pcq_download',
    upload_mangle_comment: 'ISP PCQ upload',
    download_mangle_comment: 'ISP PCQ download',
  },
}

interface RouterServicesDialogProps {
  open: boolean
  onClose: () => void
  initialTab?: 'services' | 'topology' | 'alerts'
  interfaceRates?: InterfaceRates
  router: {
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
    alert_config?: Partial<DeviceAlertConfig> | null
    network_fingerprint?: NetworkFingerprint | null
    status?: string | null
    uptime?: string | null
    security_mode?: RouterSettingsForm['security_mode']
    traffic_accounting?: RouterSettingsForm['traffic_accounting']
    speed_control_type?: RouterSettingsForm['speed_control_type']
    resource_config?: RouterSettingsForm['resource_config'] | null
    parent_queue?: string | null
    address_list?: string | null
    suspend_list?: string | null
    ros_version?: string | null
    settings_configured?: boolean
  }
  onSuccess: () => void
}

function resourcesFor(router: RouterServicesDialogProps['router']): RouterSettingsForm['resource_config'] {
  const stored = router.resource_config
  return {
    security: {
      ...DEFAULT_RESOURCES.security,
      ...(stored?.security ?? {}),
      ...(!stored && router.suspend_list ? { suspend_list: router.suspend_list } : {}),
    },
    traffic: {},
    speed_control: {
      ...DEFAULT_RESOURCES.speed_control,
      ...(stored?.speed_control ?? {}),
      ...(!stored && router.parent_queue ? { parent_queue: router.parent_queue } : {}),
      ...(!stored && router.address_list ? { client_address_list: router.address_list } : {}),
    },
  }
}

interface SyncJob {
  status: 'pending' | 'running' | 'done' | 'failed'
  total: number
  processed: number
  imported_count: number
  sync_pending_count: number
  error: string | null
}

function getErrorDetail(error: unknown): string | undefined {
  return (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail
}

export function RouterServicesDialog({
  open,
  onClose,
  initialTab = 'services',
  interfaceRates = {},
  router,
  onSuccess,
}: RouterServicesDialogProps) {
  const queryClient = useQueryClient()
  const [dialogTab, setDialogTab] = useState<'services' | 'topology' | 'alerts'>(initialTab)
  useEffect(() => {
    if (open) setDialogTab(initialTab)
  }, [open, initialTab])
  const { data: systemSettings } = useQuery({
    queryKey: ['system-settings'],
    queryFn: getSystemSettings,
    enabled: open,
  })
  const ispsetupIpMissing = open && !systemSettings?.ispsetup.ispsetup_server_ip
  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<RouterSettingsForm>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      security_mode: 'none_api',
      traffic_accounting: 'api',
      speed_control_type: 'simple_queues',
      resource_config: DEFAULT_RESOURCES,
    },
  })

  useEffect(() => {
    if (open) {
      setSyncJobId(null)
      setSyncStartError(null)
      reset({
        security_mode: router.security_mode ?? 'none_api',
        traffic_accounting: router.traffic_accounting ?? 'api',
        speed_control_type: router.speed_control_type ?? 'simple_queues',
        resource_config: resourcesFor(router),
      })
    }
  }, [router, open, reset])

  const [syncJobId, setSyncJobId] = useState<string | null>(null)
  const [syncStartError, setSyncStartError] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: async (values: RouterSettingsForm) => api.put(`/routers/${router.id}/settings`, values, { timeout: 120_000 }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['router', router.id] })
      queryClient.invalidateQueries({ queryKey: ['routers'] })
      onSuccess()
      onClose()
    },
  })

  // Sincronizar: recrea en el router las colas y listas de los clientes (en segundo plano, con progreso).
  const syncMutation = useMutation({
    mutationFn: async () => (await api.post<{ id: string }>(`/routers/${router.id}/sync-clients`)).data.id,
    onMutate: () => {
      setSyncJobId(null)
      setSyncStartError(null)
    },
    onSuccess: (jobId) => setSyncJobId(jobId),
    onError: (error) => setSyncStartError(getErrorDetail(error) ?? 'No se pudo iniciar la sincronización de clientes.'),
  })

  const { data: syncJob } = useQuery({
    queryKey: ['router-sync-job', syncJobId],
    queryFn: async () => (await api.get<SyncJob>(`/clients/import/jobs/${syncJobId}`)).data,
    enabled: !!syncJobId,
    refetchInterval: (query) => (['done', 'failed'].includes(query.state.data?.status ?? '') ? false : 1000),
  })
  const syncRunning = !!syncJobId && (!syncJob || ['pending', 'running'].includes(syncJob.status))
  const syncPercent = syncJob && syncJob.total > 0 ? Math.min(100, Math.round((syncJob.processed / syncJob.total) * 100)) : 0

  const { data: profilesData } = useQuery({
    queryKey: ['router-operation-profiles'],
    queryFn: async () => (await api.get<{ profiles: OperationProfile[] }>('/routers/operation-profiles')).data.profiles,
    enabled: open,
    staleTime: Infinity,
  })
  const trafficAccounting = watch('traffic_accounting')
  const speedControlMode = watch('speed_control_type')
  const securityModeValue = watch('security_mode')
  // Recursos que ya existen en el router, para elegirlos o escribir un nombre nuevo (se crea al guardar).
  const { data: routerResources, isError: resourcesUnavailable } = useQuery({
    queryKey: ['router-resources', router.id],
    queryFn: async () => (await api.get<RouterResources>(`/routers/${router.id}/resources`)).data,
    enabled: open,
    staleTime: 30_000,
    retry: false,
  })
  const { data: compatibility } = useQuery({
    queryKey: ['router-settings-compatibility', securityModeValue, trafficAccounting, speedControlMode],
    queryFn: async () => (await api.get<Compatibility>('/routers/settings-compatibility', {
      params: {
        security_mode: securityModeValue,
        traffic_accounting: trafficAccounting,
        speed_control_type: speedControlMode,
      },
    })).data,
    enabled: open,
  })

  if (!open) return null

  const applyProfile = (key: string) => {
    const profile = profilesData?.find((p) => p.key === key)
    if (!profile) return
    setValue('security_mode', profile.security_mode, { shouldDirty: true })
    setValue('traffic_accounting', profile.traffic_accounting, { shouldDirty: true })
    setValue('speed_control_type', profile.speed_control_type, { shouldDirty: true })
    setValue('resource_config.security.suspend_firewall_rule', profile.suspend_firewall_rule, { shouldDirty: true })
  }

  const trafficNeedsIspsetupIp = trafficAccounting === 'traffic_flow'
  const speedMode = watch('speed_control_type')
  const securityMode = watch('security_mode')
  // La lista de suspendidos solo la usan los clientes de IP estática; los PPPoE se suspenden deshabilitando su secret.
  const usesSuspendList = securityMode === 'none_api' || securityMode === 'ppp_static_api'
  const simpleQueueStructure = watch('resource_config.speed_control.simple_queue_structure')
  const errorDetail = (saveMutation.error as { response?: { data?: { detail?: string } } } | null)
    ?.response?.data?.detail
  const fieldError = (message?: string) => message && <p className="mt-1 text-xs text-destructive">{message}</p>
  const optionsFor = (kind: ResourceKind): string[] => {
    if (!routerResources) return []
    if (kind === 'address_list') return routerResources.address_lists
    if (kind === 'simple_queue') return routerResources.simple_queues
    if (kind === 'pcq_type') return routerResources.queue_types.filter((t) => t.kind === 'pcq').map((t) => t.name)
    return []
  }
  // Estado del nombre escrito: existe en el router (se usa tal cual) o es nuevo (se crea al guardar).
  const resourceStatus = (kind: ResourceKind, value: string | undefined) => {
    const name = value?.trim()
    if (!name || !routerResources) return null
    if (optionsFor(kind).includes(name)) return { text: 'Existe en el router: se usará tal cual', tone: 'ok' as const }
    if (kind === 'pcq_type' && routerResources.queue_types.some((t) => t.name === name)) {
      return { text: 'Existe pero no es de tipo PCQ', tone: 'warn' as const }
    }
    return { text: 'Nuevo: se creará al guardar', tone: 'new' as const }
  }
  const resourceInput = (
    name: Parameters<typeof register>[0],
    label: string,
    kind: ResourceKind,
    hint?: string,
  ) => {
    const value = watch(name as never) as unknown as string | undefined
    return (
      <ResourceCombobox
        label={label}
        registration={register(name)}
        value={value}
        options={optionsFor(kind)}
        onSelect={(selected) => setValue(name as never, selected as never, { shouldDirty: true, shouldValidate: true })}
        status={resourceStatus(kind, value)}
        hint={hint}
      />
    )
  }
  const input = (name: Parameters<typeof register>[0], label: string, hint?: string) => (
    <div>
      <label className="mb-1.5 block text-xs font-medium text-foreground">{label}</label>
      <input {...register(name)} className="input-field font-mono" />
      {hint && <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="glass-card w-full max-w-5xl mx-4 animate-fade-in h-5/6 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-border p-5 shrink-0">
          <div className="flex items-center gap-3">
            <Settings2 className="h-5 w-5 text-brand-400" />
            <div>
              <h2 className="text-base font-semibold text-foreground">Ajustes de Router</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{router.name}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground"><X className="h-5 w-5" /></button>
        </div>

        {/* Pestañas internas de Ajustes: Servicios | Ficha y Topología */}
        <div className="border-b border-border bg-secondary/10 shrink-0 px-5">
          <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Secciones de ajustes del router">
            <button
              type="button"
              role="tab"
              aria-selected={dialogTab === 'services'}
              onClick={() => setDialogTab('services')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                dialogTab === 'services'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              Servicios
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dialogTab === 'topology'}
              onClick={() => setDialogTab('topology')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                dialogTab === 'topology'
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
              aria-selected={dialogTab === 'alerts'}
              onClick={() => setDialogTab('alerts')}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                dialogTab === 'alerts'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              Alertas
            </button>
          </div>
        </div>

        {dialogTab === 'topology' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
              <NetworkIdentityPanel kind="router" device={router} isAdmin />
              <TopologyTab
                routerId={router.id}
                router={router}
                interfaceRates={interfaceRates}
                pollingPaused={false}
                isAdmin
              />
            </div>
            <div className="flex justify-end border-t border-border/50 px-5 py-4 shrink-0">
              <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
            </div>
          </div>
        ) : dialogTab === 'alerts' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              <DeviceAlertsPanel
                key={`${router.id}:${router.alert_notifications}:${JSON.stringify(router.alert_config ?? {})}`}
                kind="router"
                device={router}
                isAdmin
              />
            </div>
            <div className="flex justify-end border-t border-border/50 px-5 py-4 shrink-0">
              <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
            </div>
          </div>
        ) : (
        <>
        {resourcesUnavailable && (
          <p className="mx-5 mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-400">
            No se pudieron leer las listas y colas del router; escriba los nombres a mano. Se crearán si no existen.
          </p>
        )}

        {saveMutation.isError && (
          <p className="mx-5 mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {errorDetail ?? 'No se pudo guardar y aplicar la configuración.'}
          </p>
        )}

        <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit((values) => saveMutation.mutate(values))}>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            {/* Fila 1: Perfil de operación + Registro de tráfico */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="rounded-xl border border-border/50 bg-secondary/10 p-4 space-y-3">
                <div>
                  <label htmlFor="router-operation-profile" className="mb-1.5 block text-sm font-semibold text-foreground">Perfil de operación</label>
                  <select
                    id="router-operation-profile"
                    value={compatibility?.profile ?? 'custom'}
                    onChange={(event) => event.target.value !== 'custom' && applyProfile(event.target.value)}
                    className="input-field cursor-pointer"
                  >
                    {profilesData?.map((profile) => <option key={profile.key} value={profile.key}>{profile.name}</option>)}
                    <option value="custom">Personalizado</option>
                  </select>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {profilesData?.find((p) => p.key === compatibility?.profile)?.description
                      ?? 'Combinación a medida de Seguridad, Registro de tráfico y Control de velocidad.'}
                  </p>
                </div>
                {compatibility?.errors.map((message) => (
                  <div key={message} className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                    <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{message}</span>
                  </div>
                ))}
                {compatibility?.warnings.map((message) => (
                  <div key={message} className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-400">
                    <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{message}</span>
                  </div>
                ))}
              </section>

              <section className="rounded-xl border border-border/50 bg-secondary/10 p-4 space-y-3">
                <div>
                  <label htmlFor="router-traffic-accounting" className="mb-1.5 block text-sm font-semibold text-foreground">Registro de tráfico</label>
                  <select id="router-traffic-accounting" {...register('traffic_accounting')} className="input-field cursor-pointer">
                    <option value="api">API RouterOS (recomendado)</option>
                    <option value="traffic_flow">Traffic Flow (RouterOS V7.x, avanzado)</option>
                    <option value="queue_accounting">Colas / Queue accounting</option>
                    <option value="none">Ninguno</option>
                  </select>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {trafficAccounting === 'api' && 'ISPSETUP lee por la API las conexiones y contadores del router. No requiere configurar nada en RouterOS ni la IP de ISPSETUP, y empieza al agregar el router.'}
                    {trafficAccounting === 'traffic_flow' &&'Mide por cliente a partir de los flujos que exporta el router (IP estática y PPPoE). Funciona con cualquier control de velocidad, incluido PCQ.'}
                    {trafficAccounting === 'queue_accounting' && 'Lee los contadores de las colas del router (estáticas y dinámicas PPPoE). Requiere una cola por cliente: no sirve con PCQ ni sin control de velocidad.'}
                    {trafficAccounting === 'none' && 'No se sondea el router: no se guardan mediciones por cliente ni por interfaz, y los gráficos de tráfico quedarán sin datos.'}
                  </p>
                </div>
                {ispsetupIpMissing && trafficNeedsIspsetupIp && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-400">
                    <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                    <span>
                      Falta configurar la IP del servidor ISPSETUP en Ajustes ▸ Integraciones. Sin ella,
                      RouterOS rechazará este modo y el guardado fallará.
                    </span>
                  </div>
                )}
              </section>
            </div>

            {/* Fila 2: Seguridad */}
            <section className="rounded-xl border border-border/50 bg-secondary/10 p-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
                <div>
                  <label htmlFor="router-security-mode" className="mb-1.5 block text-sm font-semibold text-foreground">Seguridad</label>
                  <select id="router-security-mode" {...register('security_mode')} className="input-field cursor-pointer">
                    <option value="none_api">Ninguno / Accounting API</option>
                    <option value="ppp_api">PPP / Accounting API</option>
                    <option value="ppp_static_api">PPP + IP estática / Accounting API</option>
                  </select>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {securityMode === 'ppp_api' && 'Los clientes PPPoE se suspenden deshabilitando su secret y cerrando su sesión; no usan lista de suspendidos.'}
                    {securityMode === 'ppp_static_api' && 'Los clientes PPPoE se suspenden deshabilitando su secret; los de IP estática, con la lista de suspendidos.'}
                    {securityMode === 'none_api' && 'Los clientes de IP estática se suspenden agregándolos a la lista de suspendidos.'}
                  </p>
                </div>

                {usesSuspendList && (
                  <div>
                    {resourceInput('resource_config.security.suspend_list', 'Lista de clientes suspendidos', 'address_list', 'Elija una lista del router o escriba un nombre para crear una nueva')}
                    {fieldError(errors.resource_config?.security?.suspend_list?.message)}
                  </div>
                )}
              </div>

              {usesSuspendList && (
                <div className="flex items-start gap-3 rounded-lg border border-border/40 bg-secondary/20 p-3">
                  <label className="relative mt-0.5 inline-flex flex-shrink-0 cursor-pointer select-none items-center">
                    <input
                      type="checkbox"
                      aria-label="Regla de firewall para suspendidos"
                      {...register('resource_config.security.suspend_firewall_rule')}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white"></div>
                  </label>
                  <div>
                    <span className="block text-sm font-medium text-foreground">Regla de firewall para suspendidos</span>
                    <span className="text-xs text-muted-foreground">
                      Crea en el router una regla <span className="font-mono">drop</span> en la cadena forward, al inicio, para el tráfico originado en la lista.
                      Al desactivarla, la regla se elimina. Sin ella, estar en la lista no corta el servicio.
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* Fila 3: Control de velocidad */}
            <section className="rounded-xl border border-border/50 bg-secondary/10 p-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
                <div>
                  <label htmlFor="router-speed-control" className="mb-1.5 block text-sm font-semibold text-foreground">Control de velocidad</label>
                  <select id="router-speed-control" {...register('speed_control_type')} className="input-field cursor-pointer">
                    <option value="pcq_addresslist">PCQ + Address List</option>
                    <option value="simple_queues">Colas Simples (Estáticas)</option>
                    <option value="dhcp_lease_dynamic">DHCP Lease (Colas simples dinámicas)</option>
                    <option value="none">Ninguno</option>
                  </select>
                  {speedMode === 'none' && (
                    <p className="mt-1.5 text-xs text-muted-foreground">No se crearán colas, reglas PCQ ni límites DHCP.</p>
                  )}
                </div>

                {speedMode === 'simple_queues' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-foreground">Estructura de las colas</label>
                    <select {...register('resource_config.speed_control.simple_queue_structure')} className="input-field cursor-pointer">
                      <option value="standalone">Colas independientes</option>
                      <option value="parented">Colas con cola padre</option>
                    </select>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      {simpleQueueStructure === 'standalone'
                        ? 'Cada cliente tendrá una cola directa; no se creará ni asignará una cola padre.'
                        : 'Las colas de clientes se crearán como hijas de una cola padre administrada.'}
                    </p>
                  </div>
                )}

                {speedMode === 'dhcp_lease_dynamic' && input(
                  'resource_config.speed_control.dhcp_comment_template', 'Plantilla de comentario DHCP', 'Variables: {plan_name} | {client_name}, {ip}'
                )}

                {speedMode === 'pcq_addresslist' && resourceInput(
                  'resource_config.speed_control.client_address_list', 'Address List de clientes', 'address_list', 'Elija una lista del router o escriba un nombre para crear una nueva'
                )}
              </div>

              {speedMode === 'simple_queues' && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {simpleQueueStructure === 'parented' && resourceInput('resource_config.speed_control.parent_queue', 'Nombre de la cola padre', 'simple_queue', 'Elija una cola del router o escriba un nombre para crear una nueva')}
                  {input('resource_config.speed_control.client_queue_name_template', 'Plantilla de cola hija', 'Variables: {client_name}, {plan_name}, {ip}')}
                </div>
              )}

              {speedMode === 'pcq_addresslist' && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {resourceInput('resource_config.speed_control.pcq_upload_type', 'Tipo PCQ de subida', 'pcq_type', 'Existente = se usa tal cual')}
                  {resourceInput('resource_config.speed_control.pcq_download_type', 'Tipo PCQ de descarga', 'pcq_type', 'Existente = se usa tal cual')}
                  {input('resource_config.speed_control.upload_packet_mark', 'Marca de paquetes de subida')}
                  {input('resource_config.speed_control.download_packet_mark', 'Marca de paquetes de descarga')}
                  {input('resource_config.speed_control.upload_queue_tree', 'Queue Tree de subida')}
                  {input('resource_config.speed_control.download_queue_tree', 'Queue Tree de descarga')}
                  {input('resource_config.speed_control.upload_mangle_comment', 'Comentario Mangle de subida')}
                  {input('resource_config.speed_control.download_mangle_comment', 'Comentario Mangle de descarga')}
                </div>
              )}
              {speedMode !== 'none' && (
                <div className="space-y-3 border-t border-border/50 pt-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs text-muted-foreground">
                      Recrea en el router las colas y listas de los clientes que falten (por ejemplo, si las borraste a mano).
                    </p>
                    <button
                      type="button"
                      onClick={() => syncMutation.mutate()}
                      disabled={!router.settings_configured || syncMutation.isPending || syncRunning || saveMutation.isPending}
                      title={router.settings_configured ? 'Recrea en el router las colas y listas de los clientes' : 'Aplica los ajustes primero'}
                      className="btn-secondary shrink-0"
                    >
                      {(syncMutation.isPending || syncRunning) && <Loader2 className="h-4 w-4 animate-spin" />}
                      {syncRunning ? 'Sincronizando…' : 'Sincronizar'}
                    </button>
                  </div>
      {(syncMutation.isPending || syncJobId || syncStartError) && (
        <div className="rounded-lg border border-border/50 bg-background/40 px-3 py-2.5 text-sm" role="status" aria-live="polite">
          {syncStartError ? (
            <p className="text-destructive">{syncStartError}</p>
          ) : !syncJobId ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Iniciando sincronización…
            </p>
          ) : syncJob?.status === 'failed' ? (
            <p className="text-destructive">La sincronización de clientes falló: {syncJob.error ?? 'error desconocido'}</p>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-foreground">
                  {syncRunning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {syncRunning ? 'Sincronizando clientes con el router…' : 'Sincronización terminada'}
                </span>
                <span className="font-mono text-muted-foreground">
                  {syncJob?.processed ?? 0} / {syncJob?.total ?? 0}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={syncRunning ? syncPercent : 100}>
                <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${syncRunning ? syncPercent : 100}%` }} />
              </div>
              {!syncRunning && (
                <p className="text-xs text-muted-foreground">
                  {syncJob?.imported_count ?? 0} sincronizados
                  {(syncJob?.sync_pending_count ?? 0) > 0 && ` · ${syncJob?.sync_pending_count} pendientes de reintento (se aplicarán cuando el router responda)`}
                </p>
              )}
            </div>
          )}
        </div>
      )}
                </div>
              )}
            </section>
          </div>

          <div className="flex justify-end gap-3 border-t border-border/50 px-5 py-4">
            <button type="button" onClick={onClose} className="btn-secondary">Cerrar</button>
            <button type="submit" disabled={saveMutation.isPending || syncRunning || compatibility?.valid === false} className="btn-primary">
              {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {saveMutation.isPending ? 'Aplicando…' : 'Guardar y aplicar'}
            </button>
          </div>
        </form>
        </>
        )}
      </div>
    </div>,
    document.body
  )
}
