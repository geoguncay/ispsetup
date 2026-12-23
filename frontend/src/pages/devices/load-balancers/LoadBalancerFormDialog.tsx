import { apiDetail } from '@/lib/apiError'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useForm, Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { X, Loader2, Trash2, Shuffle, Key, Waypoints } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import { DEFAULT_API_OPTIONS, portForSsl, type ApiOptions } from '@/pages/devices/shared/apiOptions'
import { getZeroTierSettings, getZeroTierMembers } from '@/services/zerotier'
import { Overlay } from '@/components/ui/Overlay'
import { LbInfoTab } from '@/pages/devices/load-balancers/form/LbInfoTab'
import { LbCredentialsTab } from '@/pages/devices/load-balancers/form/LbCredentialsTab'
import { LbTopologyTab } from '@/pages/devices/load-balancers/form/LbTopologyTab'
import { loadBalancerSchema, type LoadBalancerFormData } from '@/pages/devices/load-balancers/form/loadBalancerSchema'
import type { LoadBalancerFormDialogProps, Site, TestResult } from '@/pages/devices/load-balancers/form/types'
import { DEFAULT_CENTER } from '@/components/maps/mapDefaults'
import { capacityToMbps, mbpsToCapacity, type CapacityUnit } from '@/lib/capacity'
import 'leaflet/dist/leaflet.css'
export function LoadBalancerFormDialog({
  open,
  onClose,
  loadBalancer,
  initialTab = 'info',
  interfaces = [],
  onSuccess,
  onDelete,
}: LoadBalancerFormDialogProps) {
  const isEdit = !!loadBalancer
  const queryClient = useQueryClient()
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [tab, setTab] = useState<'info' | 'credentials' | 'topology'>(initialTab)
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

  // Map fly-to target (separado de las coords del equipo)
  const [mapFlyTarget, setMapFlyTarget] = useState<[number, number] | null>(null)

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
  } = useForm<LoadBalancerFormData>({
    resolver: zodResolver(loadBalancerSchema) as unknown as Resolver<LoadBalancerFormData>,
    defaultValues: {
      api_port: 8728,
      ...DEFAULT_API_OPTIONS,
    },
  })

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
          console.warn('Geolocation error:', error)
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

  // Se inicializa solo al abrirse (o al cambiar de balanceador): cada refresco del objeto
  // `loadBalancer` reiniciaría los campos que el usuario está editando.
  const initKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!open) {
      initKeyRef.current = null
      return
    }
    const initKey = `${loadBalancer?.id ?? 'new'}|${initialTab}`
    if (initKeyRef.current === initKey) return
    initKeyRef.current = initKey

    {
      setTab(initialTab)
      setTestResult(null)
      setShowPassword(false)
      if (loadBalancer) {
        reset({
          id: loadBalancer.id,
          name: loadBalancer.name,
          ip: loadBalancer.ip,
          api_port: loadBalancer.api_port,
          api_username: loadBalancer.api_username,
          api_timeout: loadBalancer.api_timeout ?? DEFAULT_API_OPTIONS.api_timeout,
          api_attempts: loadBalancer.api_attempts ?? DEFAULT_API_OPTIONS.api_attempts,
          api_ssl: loadBalancer.api_ssl ?? false,
          api_debug: loadBalancer.api_debug ?? false,
          password_api: '',
          hw_model: loadBalancer.hw_model ?? '',
          notes: loadBalancer.notes ?? '',
          latitude: loadBalancer.latitude ?? null,
          longitude: loadBalancer.longitude ?? null,
          site_id: loadBalancer.site_id ?? null,
          zerotier_node_id: loadBalancer.zerotier_node_id ?? null,
          access_type: (loadBalancer.access_type as LoadBalancerFormData['access_type']) ?? null,
          lan_ip: loadBalancer.lan_ip ?? '',
          default_wan_interface: loadBalancer.default_wan_interface ?? loadBalancer.wan_links?.[0]?.interface ?? 'ether1',
          ping_target: loadBalancer.ping_target?.trim() || '1.1.1.1',
        })
        const downInit = mbpsToCapacity(loadBalancer.bandwidth_down, '1')
        const upInit = mbpsToCapacity(loadBalancer.bandwidth_up, '1')
        setDownCapacity(downInit.value)
        setDownUnit(downInit.unit)
        setUpCapacity(upInit.value)
        setUpUnit(upInit.unit)
        resetSiteState(loadBalancer.site_id ?? '')
      } else {
        reset({
          id: undefined,
          ...DEFAULT_API_OPTIONS,
          api_port: 8728,
          name: '',
          ip: '',
          api_username: '',
          password_api: '',
          latitude: null,
          longitude: null,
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
  }, [open, loadBalancer, initialTab, reset, setValue, handleGetLocation])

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
        const site = sites.find((s) => s.id === val)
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
    mutationFn: async (data: LoadBalancerFormData) => {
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
        const { data: saved } = await api.put(`/load-balancers/${loadBalancer!.id}`, payload)
        return saved as { id: string }
      } else {
        const { data: saved } = await api.post('/load-balancers', payload)
        return saved as { id: string }
      }
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['load-balancer-stats-resources', saved.id] })
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['load-balancer-stats-resources', saved.id] })
      }, 2500)
      onSuccess(saved)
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
      load_balancer_id: loadBalancer?.id || undefined,
    }

    try {
      const { data } = await api.post('/load-balancers/test-connection', testPayload)
      setTestResult(data)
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
      setTab('info')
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
              {isEdit ? `Editar: ${loadBalancer!.name}` : 'Agregar Balanceador de Carga'}
            </h2>
          </div>
          <button
            id="close-load-balancer-dialog"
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
              onClick={() => setTab('info')}
              className={`px-5 py-3 text-sm font-medium flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${tab === 'info'
                  ? 'border-brand-500 text-brand-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Shuffle className="w-4 h-4" />
              Información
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
              Credenciales API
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
          id="load-balancer-form"
          onSubmit={handleSubmit((data) => saveMutation.mutate(data), onFormError)}
          className="flex flex-col flex-1 min-h-0"
        >
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* TAB: INFORMACIÓN Y UBICACIÓN */}
            {tab === 'info' && (
              <LbInfoTab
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
              <LbCredentialsTab
                form={{ register, setValue, watch, errors }}
                isEdit={isEdit}
                ztConfigured={ztConfigured}
                ztMembers={ztMembers}
                isLoadingZtMembers={isLoadingZtMembers}
                showPassword={showPassword}
                setShowPassword={setShowPassword}
                apiOptions={apiOptions}
                handleApiOptions={handleApiOptions}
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
              <LbTopologyTab
                form={{ register, setValue, watch, errors }}
                loadBalancer={loadBalancer}
                interfaces={interfaces}
                isEdit={isEdit}
                handleTest={handleTest}
                isTesting={isTesting}
                testResult={testResult}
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
                    onDelete?.(loadBalancer!.id)
                  }}
                  className="btn-destructive px-4 justify-center flex items-center gap-1.5"
                  title="Eliminar balanceador"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Eliminar</span>
                </button>
              )}
            </div>

            <div className="flex gap-3">
              <button
                type="submit"
                id="save-load-balancer-btn"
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
