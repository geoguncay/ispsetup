import { apiDetail } from '@/lib/apiError'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useForm, Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { X, Loader2, Trash2, Server, Key, Waypoints } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DEFAULT_API_OPTIONS, portForSsl, type ApiOptions } from '@/pages/devices/shared/apiOptions'
import { getZeroTierSettings, getZeroTierMembers } from '@/services/zerotier'
import api from '@/services/api'
import { Overlay } from '@/components/ui/Overlay'
import { RouterDeviceTab } from '@/pages/devices/routers/form/RouterDeviceTab'
import { RouterCredentialsTab } from '@/pages/devices/routers/form/RouterCredentialsTab'
import { RouterTopologyTab } from '@/pages/devices/routers/form/RouterTopologyTab'
import { routerSchema, type RouterFormData } from '@/pages/devices/routers/form/routerSchema'
import type { DetectedInterface, RouterFormDialogProps, Site, TestResult } from '@/pages/devices/routers/form/types'
import { DEFAULT_CENTER } from '@/components/maps/mapDefaults'
import { capacityToMbps, mbpsToCapacity, type CapacityUnit } from '@/lib/capacity'
import 'leaflet/dist/leaflet.css'

// Icono personalizado SVG de Leaflet para evitar problemas de rutas de Vite (Color Violeta para Routers)





export function RouterFormDialog({ open, onClose, router, initialTab = 'device', interfaceRates = {}, onSuccess, onDelete }: RouterFormDialogProps) {
  const isEdit = !!router
  const queryClient = useQueryClient()
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [tab, setTab] = useState<'device' | 'credentials' | 'topology'>(initialTab)
  const [downCapacity, setDownCapacity] = useState('1')
  const [downUnit, setDownUnit] = useState<CapacityUnit>('Gbps')
  const [upCapacity, setUpCapacity] = useState('1')
  const [upUnit, setUpUnit] = useState<CapacityUnit>('Gbps')

  // Site selector state
  const [siteSelectorValue, setSiteSelectorValue] = useState<string>('')
  const [siteMode, setSiteMode] = useState<'normal' | 'create'>('normal')
  const [siteInput, setSiteInput] = useState('')
  const [siteInputLat, setSiteInputLat] = useState('')
  const [siteInputLng, setSiteInputLng] = useState('')
  const [siteError, setSiteError] = useState<string | null>(null)

  // Map fly-to target (separate from router coords)
  const [mapFlyTarget, setMapFlyTarget] = useState<[number, number] | null>(null)

  // Consultar lista de Sitios
  const { data: sites = [] } = useQuery<Site[]>({
    queryKey: ['sites-list'],
    queryFn: async () => {
      const { data } = await api.get('/sites')
      return data
    },
    enabled: open,
  })

  // ZeroTier: solo se consulta si la integración está configurada
  const { data: ztSettings } = useQuery({
    queryKey: ['zerotier-settings'],
    queryFn: getZeroTierSettings,
    enabled: open,
  })
  const ztConfigured = Boolean(ztSettings?.zt_network_id && ztSettings?.zt_api_token_set)

  // Interfaces del router ya guardado (la prueba de conexión aporta las de un router nuevo o editado).
  const { data: savedInterfaces = [] } = useQuery<DetectedInterface[]>({
    queryKey: ['router-interfaces', router?.id],
    queryFn: async () => (await api.get(`/routers/${router!.id}/interfaces`)).data,
    enabled: open && Boolean(router?.id),
    retry: false,
    refetchOnWindowFocus: false,
  })

  const { data: ztMembers = [], isLoading: isLoadingZtMembers } = useQuery({
    queryKey: ['zerotier-members'],
    queryFn: getZeroTierMembers,
    enabled: open && ztConfigured,
  })

  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setValue,
    watch,
    trigger,
    formState: { errors },
  } = useForm<RouterFormData>({
    resolver: zodResolver(routerSchema) as unknown as Resolver<RouterFormData>,
    defaultValues: {
      api_port: 8728,
      ...DEFAULT_API_OPTIONS,
      traffic_monitoring: true,
      speed_control: true,
      sync_logs: true,
      alert_notifications: true,
    },
  })

  // Observar latitude y longitude en tiempo real para el marcador del mapa
  const latVal = watch('latitude')
  const lngVal = watch('longitude')

  const handleGetLocation = useCallback(() => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setValue('latitude', Number(position.coords.latitude.toFixed(6)))
          setValue('longitude', Number(position.coords.longitude.toFixed(6)))
        },
        (error) => {
          console.warn("Geolocation error:", error)
        },
        { enableHighAccuracy: true, timeout: 5000 }
      )
    }
  }, [setValue])

  const resetSiteState = (siteId: string = '') => {
    setSiteSelectorValue(siteId)
    setSiteMode('normal')
    setSiteInput('')
    setSiteInputLat('')
    setSiteInputLng('')
    setSiteError(null)
    setMapFlyTarget(null)
  }

  // El formulario se inicializa solo al abrirse (o al cambiar de router). Sin este guardia, cada
  // refresco del objeto `router` (polling o foco de ventana) reiniciaba todos los campos.
  const initKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!open) {
      initKeyRef.current = null
      return
    }
    const initKey = `${router?.id ?? 'new'}|${initialTab}`
    if (initKeyRef.current === initKey) return
    initKeyRef.current = initKey

    {
      setTab(initialTab)
      setTestResult(null)
      setShowPassword(false)
      if (router) {
        reset({
          id: router.id,
          name: router.name,
          ip: router.ip,
          api_port: router.api_port,
          api_username: router.api_username,
          api_timeout: router.api_timeout ?? DEFAULT_API_OPTIONS.api_timeout,
          api_attempts: router.api_attempts ?? DEFAULT_API_OPTIONS.api_attempts,
          api_ssl: router.api_ssl ?? false,
          api_debug: router.api_debug ?? false,
          password_api: '',
          hw_model: router.hw_model ?? '',
          notes: router.notes ?? '',
          latitude: router.latitude ?? null,
          longitude: router.longitude ?? null,
          traffic_monitoring: router.traffic_monitoring ?? true,
          speed_control: router.speed_control ?? true,
          sync_logs: router.sync_logs ?? true,
          alert_notifications: router.alert_notifications ?? true,
          site_id: router.site_id ?? null,
          zerotier_node_id: router.zerotier_node_id ?? null,
          access_type: (router.access_type as RouterFormData['access_type']) ?? null,
          lan_ip: router.lan_ip ?? '',
          default_wan_interface: router.default_wan_interface ?? 'ether1',
          ping_target: router.ping_target?.trim() || '1.1.1.1',
        })
        const downInit = mbpsToCapacity(router.bandwidth_down, '1')
        const upInit = mbpsToCapacity(router.bandwidth_up, '1')
        setDownCapacity(downInit.value)
        setDownUnit(downInit.unit)
        setUpCapacity(upInit.value)
        setUpUnit(upInit.unit)
        resetSiteState(router.site_id ?? '')
      } else {
        const savedPort = localStorage.getItem('isp_default_api_port')
        const savedUsername = localStorage.getItem('isp_default_api_username')
        const savedPassword = localStorage.getItem('isp_default_password_api')
        const savedMonitoring = localStorage.getItem('isp_default_traffic_monitoring')
        const savedSpeedControl = localStorage.getItem('isp_default_speed_control')

        reset({
          id: undefined,
          ...DEFAULT_API_OPTIONS,
          api_port: savedPort ? parseInt(savedPort) : 8728,
          name: '',
          ip: '',
          api_username: savedUsername || '',
          password_api: savedPassword || '',
          latitude: null,
          longitude: null,
          traffic_monitoring: savedMonitoring !== null ? savedMonitoring === 'true' : true,
          speed_control: savedSpeedControl !== null ? savedSpeedControl === 'true' : true,
          sync_logs: true,
          alert_notifications: true,
          site_id: null,
          zerotier_node_id: null,
          access_type: null,
          lan_ip: '',
          default_wan_interface: 'ether1',
          ping_target: '1.1.1.1',
        })
        setDownCapacity('1')
        setDownUnit('Gbps')
        setUpCapacity('1')
        setUpUnit('Gbps')
        resetSiteState()
        handleGetLocation()
      }
    }
  }, [open, router, initialTab, reset, setValue, handleGetLocation])

  // Interfaces a ofrecer: las de la última prueba de conexión, o las del router guardado.
  const detectedInterfaces = testResult?.interfaces?.length ? testResult.interfaces : savedInterfaces

  // Si la interfaz WAN elegida tiene velocidad de enlace, usarla como capacidad de descarga y subida.
  const applyWanSpeed = (name: string, interfaces: DetectedInterface[] = detectedInterfaces) => {
    const speed = interfaces.find((iface) => iface.name === name.trim())?.speed_mbps
    if (!speed) return
    const capacity = mbpsToCapacity(speed)
    setDownCapacity(capacity.value)
    setDownUnit(capacity.unit)
    setUpCapacity(capacity.value)
    setUpUnit(capacity.unit)
  }

  // Site mutations
  const createSiteMutation = useMutation({
    mutationFn: async (payload: { name: string; latitude?: number | null; longitude?: number | null }) => {
      const { data } = await api.post('/sites', payload)
      return data as Site
    },
    onSuccess: (newSite) => {
      queryClient.invalidateQueries({ queryKey: ['sites-list'] })
      setSiteSelectorValue(newSite.id)
      setValue('site_id', newSite.id)
      setSiteMode('normal')
      setSiteInput('')
      setSiteInputLat('')
      setSiteInputLng('')
      setSiteError(null)
      if (newSite.latitude && newSite.longitude) {
        setMapFlyTarget([newSite.latitude, newSite.longitude])
      }
    },
    onError: (err: unknown) => {
      setSiteError(apiDetail(err) ?? 'Error al crear el sitio')
    },
  })

  const handleSiteSelectChange = (val: string) => {
    setSiteError(null)
    if (val === '__new__') {
      setSiteSelectorValue('__new__')
      setSiteMode('create')
      setSiteInput('')
      setSiteInputLat(latVal ? String(latVal) : '')
      setSiteInputLng(lngVal ? String(lngVal) : '')
      setValue('site_id', null)
    } else {
      setSiteSelectorValue(val)
      setSiteMode('normal')
      setValue('site_id', val || null)
      if (val) {
        const site = sites.find(s => s.id === val)
        if (site?.latitude && site?.longitude) {
          setValue('latitude', site.latitude)
          setValue('longitude', site.longitude)
          setMapFlyTarget([site.latitude, site.longitude])
        }
      }
    }
  }

  const handleCreateSite = () => {
    if (!siteInput.trim()) return
    createSiteMutation.mutate({
      name: siteInput.trim(),
      latitude: siteInputLat ? parseFloat(siteInputLat) : null,
      longitude: siteInputLng ? parseFloat(siteInputLng) : null,
    })
  }

  const saveMutation = useMutation({
    mutationFn: async (data: RouterFormData) => {
      const payload: any = { ...data }
      delete payload.id
      if (isEdit && !payload.password_api) {
        delete payload.password_api
      }
      if (!payload.latitude || isNaN(Number(payload.latitude))) payload.latitude = null
      if (!payload.longitude || isNaN(Number(payload.longitude))) payload.longitude = null
      if (!payload.site_id) payload.site_id = null
      payload.lan_ip = payload.lan_ip?.trim() || null
      if (!payload.access_type) payload.access_type = null
      payload.default_wan_interface = payload.default_wan_interface?.trim() || null
      payload.ping_target = payload.ping_target?.trim() || null
      payload.bandwidth_down = capacityToMbps(downCapacity, downUnit)
      payload.bandwidth_up = capacityToMbps(upCapacity, upUnit)
      if (isEdit) {
        const { data: savedRouter } = await api.put(`/routers/${router!.id}`, payload)
        return savedRouter as { id: string }
      } else {
        const { data: savedRouter } = await api.post('/routers', payload)
        return savedRouter as { id: string }
      }
    },
    onSuccess: (savedRouter) => {
      queryClient.invalidateQueries({ queryKey: ['router-stats-resources', savedRouter.id] })
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['router-stats-resources', savedRouter.id] })
      }, 2500)
      onSuccess(savedRouter)
    },
  })

  const handleTest = async () => {
    const isValid = await trigger(['ip', 'api_port', 'api_username', 'password_api', 'api_timeout', 'api_attempts'])
    if (!isValid) return

    setIsTesting(true)
    setTestResult(null)

    const formValues = getValues()
    const testPayload = {
      ip: formValues.ip,
      api_port: formValues.api_port,
      api_username: formValues.api_username,
      password_api: formValues.password_api || undefined,
      api_timeout: formValues.api_timeout,
      api_attempts: formValues.api_attempts,
      api_ssl: formValues.api_ssl,
      router_id: router?.id || undefined,
    }

    try {
      const { data } = await api.post('/routers/test-connection', testPayload)
      setTestResult(data)
      if (data.success) applyWanSpeed(getValues('default_wan_interface') ?? '', data.interfaces ?? [])
    } catch (err) {
      const errorResponse = err as { response?: { data?: { detail?: string } } }
      const errMsg = errorResponse?.response?.data?.detail || 'Error al contactar el servidor'
      setTestResult({ success: false, message: errMsg, error: 'Error de red/servidor' })
    } finally {
      setIsTesting(false)
    }
  }

  const onFormError = (errors: Record<string, unknown>) => {
    const errorKeys = Object.keys(errors)
    if (errorKeys.includes('name')) {
      setTab('device')
      return
    }
    const credentialFields = ['ip', 'api_port', 'api_username', 'password_api', 'api_timeout', 'api_attempts']
    const hasCredentialError = errorKeys.some((key) => credentialFields.includes(key))
    if (hasCredentialError) {
      setTab('credentials')
      return
    }
  }

  const apiOptions: ApiOptions = {
    api_timeout: watch('api_timeout'),
    api_attempts: watch('api_attempts'),
    api_ssl: watch('api_ssl'),
    api_debug: watch('api_debug'),
  }

  const handleApiOptions = (patch: Partial<ApiOptions>) => {
    if (patch.api_timeout !== undefined) setValue('api_timeout', patch.api_timeout)
    if (patch.api_attempts !== undefined) setValue('api_attempts', patch.api_attempts)
    if (patch.api_debug !== undefined) setValue('api_debug', patch.api_debug)
    if (patch.api_ssl !== undefined) {
      setValue('api_ssl', patch.api_ssl)
      setValue('api_port', portForSsl(Number(getValues('api_port')), patch.api_ssl))
    }
    // Debug no afecta a la conexión; lo demás invalida la prueba anterior.
    if (patch.api_debug === undefined) setTestResult(null)
  }

  if (!open) return null

  const mapCenter: [number, number] = latVal && lngVal ? [latVal, lngVal] : DEFAULT_CENTER

  return (
      <Overlay panelClassName="glass-card w-full max-w-6xl mx-4 animate-fade-in h-5/6 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {isEdit ? `Editar: ${router!.name}` : 'Agregar Router'}
            </h2>
          </div>
          <button
            id="close-router-dialog"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="border-b border-border bg-secondary/10 shrink-0">
          <div className="flex overflow-x-auto">
            <button
              type="button"
              onClick={() => setTab('device')}
              className={`px-5 py-3 text-sm font-medium flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${tab === 'device'
                ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Server className="w-4 h-4" />
              Dispositivo
            </button>
            <button
              type="button"
              onClick={() => setTab('credentials')}
              className={`px-5 py-3 text-sm font-medium flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${tab === 'credentials'
                ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Key className="w-4 h-4" />
              Credenciales
            </button>
            <button
              type="button"
              onClick={() => setTab('topology')}
              className={`px-5 py-3 text-sm font-medium flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${tab === 'topology'
                ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Waypoints className="w-4 h-4" />
              Ficha y Topología
            </button>
          </div>
        </div>

        {/* Form */}
        <form
          id="router-form"
          onSubmit={handleSubmit((data) => saveMutation.mutate(data), onFormError)}
          className="flex flex-col flex-1 min-h-0"
        >
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* TAB: DISPOSITIVO Y UBICACIÓN */}
            {tab === 'device' && (
              <RouterDeviceTab
                form={{ register, setValue, watch, errors }}
                sites={sites}
                latVal={latVal}
                lngVal={lngVal}
                mapCenter={mapCenter}
                mapFlyTarget={mapFlyTarget}
                siteSelectorValue={siteSelectorValue}
                setSiteSelectorValue={setSiteSelectorValue}
                siteMode={siteMode}
                setSiteMode={setSiteMode}
                siteInput={siteInput}
                setSiteInput={setSiteInput}
                siteInputLat={siteInputLat}
                setSiteInputLat={setSiteInputLat}
                siteInputLng={siteInputLng}
                setSiteInputLng={setSiteInputLng}
                siteError={siteError}
                setSiteError={setSiteError}
                handleSiteSelectChange={handleSiteSelectChange}
                handleCreateSite={handleCreateSite}
                handleGetLocation={handleGetLocation}
                createSiteMutation={createSiteMutation}
              />
            )}

            {/* TAB: CREDENCIALES Y TEST */}
            {tab === 'credentials' && (
              <RouterCredentialsTab
                form={{ register, setValue, watch, errors }}
                isEdit={isEdit}
                ztConfigured={ztConfigured}
                ztMembers={ztMembers}
                isLoadingZtMembers={isLoadingZtMembers}
                showPassword={showPassword}
                setShowPassword={setShowPassword}
                apiOptions={apiOptions}
                handleApiOptions={handleApiOptions}
                detectedInterfaces={detectedInterfaces}
                applyWanSpeed={applyWanSpeed}
                downCapacity={downCapacity}
                setDownCapacity={setDownCapacity}
                downUnit={downUnit}
                setDownUnit={setDownUnit}
                upCapacity={upCapacity}
                setUpCapacity={setUpCapacity}
                upUnit={upUnit}
                setUpUnit={setUpUnit}
                handleTest={handleTest}
                isTesting={isTesting}
                testResult={testResult}
              />
            )}

            {/* TAB: FICHA Y TOPOLOGÍA */}
            {tab === 'topology' && (
              <RouterTopologyTab
                form={{ register, setValue, watch, errors }}
                router={router}
                isEdit={isEdit}
                handleTest={handleTest}
                isTesting={isTesting}
                testResult={testResult}
                interfaceRates={interfaceRates}
              />
            )}

            {/* Error de guardado */}
            {saveMutation.isError && (
              <div className="bg-destructive/10 border border-destructive/30 rounded-lg px-4 py-3">
                <p className="text-sm text-destructive">
                  Error al guardar. Verifica los datos e intenta de nuevo.
                </p>
              </div>
            )}
          </div>

          {/* Acciones del Footer */}
          <div className="flex justify-between items-center border-t border-border/50 px-5 py-4 shrink-0">
            <div>
              {isEdit && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onDelete?.(router!.id)
                  }}
                  className="btn-destructive px-4 justify-center flex items-center gap-1.5"
                  title="Eliminar router"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Eliminar</span>
                </button>
              )}
            </div>

            <div className="flex gap-3">
              <button
                type="submit"
                id="save-router-btn"
                disabled={saveMutation.isPending}
                className="btn-primary w-44 justify-center"
              >
                {saveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                {saveMutation.isPending ? 'Guardando...' : isEdit ? 'Guardar' : 'Agregar'}
              </button>
            </div>
          </div>
        </form>
    </Overlay>
  )
}
