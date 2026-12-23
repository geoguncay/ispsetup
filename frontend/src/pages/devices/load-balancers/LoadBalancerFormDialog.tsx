import { apiDetail } from '@/lib/apiError'
/**
 * LoadBalancerFormDialog — Modal para crear y editar balanceadores de carga,
 * con test de conexión y mapa interactivo (clonado de RouterFormDialog).
 */
import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useForm, Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { X, Loader2, CheckCircle2, XCircle, Plug, Eye, EyeOff, Trash2, MapPin, Shuffle, Key, Plus, Network, Waypoints } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MapContainer, TileLayer, Marker, useMapEvents, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import api from '@/services/api'
import { ApiOptionsFields } from '@/pages/devices/shared/ApiOptionsFields'
import { DEFAULT_API_OPTIONS, portForSsl, type ApiOptions } from '@/pages/devices/shared/apiOptions'
import { AccessTypeBadge, DraftNetworkIdentityPanel, NetworkIdentityPanel, type LanCandidate, type NetworkFingerprint } from '@/pages/devices/shared/NetworkIdentityPanel'
import { TopologyTab } from '@/pages/devices/load-balancers/profile/tabs/TopologyTab'
import type { LbInterface, LoadBalancer } from '@/pages/devices/load-balancers/profile/types'
import { getZeroTierSettings, getZeroTierMembers } from '@/services/zerotier'

// Icono personalizado SVG de Leaflet (color ámbar para distinguir del marcador violeta de Router)
const markerSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="%23f59e0b" width="36" height="36">
    <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
  </svg>
`)}`

const customMarkerIcon = L.icon({
  iconUrl: markerSvg,
  iconSize: [36, 36],
  iconAnchor: [18, 36],
  popupAnchor: [0, -30],
})

// Centrado por defecto en Quito, Ecuador
const DEFAULT_CENTER: [number, number] = [-0.180653, -78.467834]

const loadBalancerSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  ip: z.string().min(7, 'IP inválida').max(45),
  api_port: z.coerce.number().min(1).max(65535),
  api_username: z.string().min(1, 'Requerido').max(120),
  password_api: z.string().optional(),
  api_timeout: z.coerce.number().int().min(1).max(120),
  api_attempts: z.coerce.number().int().min(1).max(10),
  api_ssl: z.boolean(),
  api_debug: z.boolean(),
  hw_model: z.string().max(120).optional(),
  notes: z.string().optional(),
  latitude: z.coerce.number().optional().nullable(),
  longitude: z.coerce.number().optional().nullable(),
  site_id: z.string().optional().nullable(),
  zerotier_node_id: z.string().optional().nullable(),
  access_type: z.enum(['direct', 'zerotier', 'wireguard', 'vpn']).optional().nullable(),
  lan_ip: z.string().max(45).optional().nullable(),
  default_wan_interface: z.string().max(64).optional().nullable(),
  ping_target: z.string().max(64).optional().nullable(),
}).refine(
  (data) => {
    if (!data.id && (!data.password_api || data.password_api.trim() === '')) {
      return false
    }
    return true
  },
  {
    message: 'Requerido',
    path: ['password_api'],
  }
)

type LoadBalancerFormData = z.infer<typeof loadBalancerSchema>

interface Site {
  id: string
  name: string
  latitude?: number | null
  longitude?: number | null
}

interface LoadBalancerFormDialogProps {
  open: boolean
  onClose: () => void
  loadBalancer?: (Partial<LoadBalancer> & {
    id: string;
    name: string;
    ip: string;
    api_port: number;
    api_username: string;
    hw_model: string | null;
    notes: string | null;
    network_fingerprint?: NetworkFingerprint | null;
  }) | null
  initialTab?: 'info' | 'credentials' | 'topology'
  interfaces?: LbInterface[]
  onSuccess: (saved: { id: string }) => void
  onDelete?: (id: string) => void
}

interface TestResult {
  success: boolean
  message: string
  ros_version?: string
  uptime?: string
  error?: string
  ros_identity?: string | null
  management_interface?: string | null
  detected_access_type?: string | null
  lan_candidates?: LanCandidate[]
}

type CapacityUnit = 'Gbps' | 'Mbps'

function mbpsToCapacity(mbps: number | null | undefined, fallbackValue = ''): { value: string; unit: CapacityUnit } {
  if (!mbps || mbps <= 0) return { value: fallbackValue, unit: 'Gbps' }
  if (mbps >= 1000 && mbps % 100 === 0) return { value: String(mbps / 1000), unit: 'Gbps' }
  return { value: String(mbps), unit: 'Mbps' }
}

function capacityToMbps(raw: string, unit: CapacityUnit): number {
  const parsed = parseFloat(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.round(unit === 'Gbps' ? parsed * 1000 : parsed)
}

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

  function MapEventsHandler() {
    useMapEvents({
      click(e) {
        setValue('latitude', Number(e.latlng.lat.toFixed(6)))
        setValue('longitude', Number(e.latlng.lng.toFixed(6)))
      },
    })
    return null
  }

  function MapController({ center, flyTarget }: { center: [number, number]; flyTarget: [number, number] | null }) {
    const map = useMap()
    const lastFlyKey = useRef('')

    useEffect(() => {
      if (center[0] !== DEFAULT_CENTER[0] || center[1] !== DEFAULT_CENTER[1]) {
        map.setView(center, map.getZoom())
      }
    }, [center, map])

    useEffect(() => {
      if (flyTarget) {
        const key = `${flyTarget[0].toFixed(6)},${flyTarget[1].toFixed(6)}`
        if (key !== lastFlyKey.current) {
          lastFlyKey.current = key
          map.flyTo(flyTarget, 14, { duration: 1.0 })
        }
      }
    }, [flyTarget, map])

    return null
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

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="glass-card w-full max-w-6xl mx-4 animate-fade-in h-5/6 flex flex-col overflow-hidden">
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
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
                {/* Columna Izquierda: Formulario */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
                    <Shuffle className="w-4 h-4" /> Especificaciones del Balanceador
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1.5">
                      Nombre del balanceador *
                    </label>
                    <input
                      id="load-balancer-name"
                      type="text"
                      placeholder="Balanceador Matriz"
                      {...register('name')}
                      className="input-field"
                    />
                    {errors.name && <p className="text-xs text-destructive mt-1">{errors.name.message}</p>}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1.5">
                      Modelo hardware
                    </label>
                    <input
                      id="load-balancer-model"
                      type="text"
                      placeholder="RB5009, CCR2004-1G-12S+2XS, etc."
                      {...register('hw_model')}
                      className="input-field"
                    />
                  </div>
                  {/* Sitio / Ubicación */}
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1.5 flex items-center gap-1.5">
                      Sitio / Ubicación
                    </label>
                    <div className="flex gap-2">
                      <select
                        id="load-balancer-site"
                        aria-label="Sitio o ubicación del balanceador"
                        title="Sitio o ubicación del balanceador"
                        value={siteSelectorValue}
                        onChange={(e) => handleSiteSelectChange(e.target.value)}
                        className="input-field cursor-pointer font-medium flex-1"
                      >
                        <option value="">Sin Sitio (General)</option>
                        {sites.map((site) => (
                          <option key={site.id} value={site.id}>
                            {site.name}{site.latitude && site.longitude ? ' 📍' : ''}
                          </option>
                        ))}
                        <option value="__new__">+ Crear nuevo sitio...</option>
                      </select>
                    </div>

                    {siteError && (
                      <p className="text-xs text-destructive mt-1">{siteError}</p>
                    )}

                    {siteMode === 'create' && (
                      <div className="mt-2 p-3 border border-brand-500/30 bg-brand-500/5 rounded-lg space-y-2 animate-fade-in">
                        <p className="text-xs font-semibold text-brand-400 uppercase tracking-wider">Nuevo sitio</p>
                        <div className="flex gap-2 items-center">
                          <input
                            autoFocus
                            type="text"
                            value={siteInput}
                            onChange={(e) => setSiteInput(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateSite() } }}
                            placeholder="Nombre del sitio (ej. Torre Norte)"
                            className="input-field flex-1 text-sm"
                          />
                          <button
                            type="button"
                            disabled={!siteInput.trim() || createSiteMutation.isPending}
                            onClick={handleCreateSite}
                            className="px-3 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-sm font-semibold transition-all disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                          >
                            {createSiteMutation.isPending
                              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              : <Plus className="w-3.5 h-3.5" />}
                            Agregar
                          </button>
                          <button
                            type="button"
                            onClick={() => { setSiteMode('normal'); setSiteSelectorValue(''); setValue('site_id', null); setSiteError(null) }}
                            className="p-2 hover:bg-secondary rounded-lg text-muted-foreground transition-colors shrink-0"
                            title="Cancelar"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">Latitud del sitio</label>
                            <input
                              type="number"
                              step="0.000001"
                              value={siteInputLat}
                              onChange={(e) => setSiteInputLat(e.target.value)}
                              placeholder="-0.180653"
                              className="input-field font-mono text-xs py-1.5"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">Longitud del sitio</label>
                            <input
                              type="number"
                              step="0.000001"
                              value={siteInputLng}
                              onChange={(e) => setSiteInputLng(e.target.value)}
                              placeholder="-78.467834"
                              className="input-field font-mono text-xs py-1.5"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Coordenadas GPS del equipo */}
                  <div className="grid grid-cols-2 gap-3 pt-2">
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1.5">Latitud</label>
                      <input
                        type="number"
                        step="0.000001"
                        placeholder="-0.180653"
                        {...register('latitude')}
                        className="input-field font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1.5">Longitud</label>
                      <input
                        type="number"
                        step="0.000001"
                        placeholder="-78.467834"
                        {...register('longitude')}
                        className="input-field font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1.5">
                      Notas
                    </label>
                    <textarea
                      id="load-balancer-notes"
                      rows={3}
                      placeholder="Ubicación, observaciones..."
                      {...register('notes')}
                      className="input-field resize-none"
                    />
                  </div>
                </div>

                {/* Columna Derecha: Mapa Interactivo */}
                <div className="flex flex-col h-full min-h-[350px]">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-sm font-medium text-foreground flex items-center gap-1.5">
                      <MapPin className="w-4 h-4 text-brand-400" />
                      Marcar ubicación del balanceador en el mapa
                    </span>
                    <button
                      type="button"
                      onClick={handleGetLocation}
                      className="text-xs text-brand-400 hover:text-brand-300 transition-colors flex items-center gap-1 font-semibold"
                    >
                      <MapPin className="w-3.5 h-3.5 animate-pulse" />
                      Usar mi ubicación actual
                    </button>
                  </div>

                  <div className="flex-1 rounded-lg border border-border overflow-hidden min-h-[300px] lg:h-full relative">
                    <MapContainer
                      center={mapCenter}
                      zoom={12}
                      scrollWheelZoom={true}
                      style={{ height: '100%', width: '100%', minHeight: '300px', zIndex: 10 }}
                    >
                      <TileLayer
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />
                      <MapEventsHandler />
                      <MapController center={mapCenter} flyTarget={mapFlyTarget} />
                      {latVal && lngVal && (
                        <Marker position={[latVal, lngVal]} icon={customMarkerIcon} />
                      )}
                    </MapContainer>
                  </div>
                </div>
              </div>
            )}

            {/* TAB: CREDENCIALES Y TEST */}
            {tab === 'credentials' && (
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
                          id="load-balancer-zerotier-node"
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
                          id="load-balancer-ip"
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
                          id="load-balancer-port"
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
                          id="load-balancer-user"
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
                            id="load-balancer-password"
                            type={showPassword ? 'text' : 'password'}
                            placeholder={isEdit ? 'Dejar vacío para mantener actual' : '••••••••'}
                            {...register('password_api')}
                            className="input-field pr-11"
                          />
                          <button
                            type="button"
                            id="toggle-load-balancer-password-visibility"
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
                        <label htmlFor="lb-default-wan" className="block text-sm font-medium text-foreground mb-1.5">
                          Default WAN Interface
                        </label>
                        <input
                          id="lb-default-wan"
                          type="text"
                          placeholder="ether1"
                          {...register('default_wan_interface')}
                          className="input-field font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor="lb-ping-target" className="block text-sm font-medium text-foreground mb-1.5">
                          Ping Target
                        </label>
                        <input
                          id="lb-ping-target"
                          type="text"
                          placeholder="1.1.1.1"
                          {...register('ping_target')}
                          className="input-field font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="lb-download-capacity" className="block text-sm font-medium text-foreground mb-1.5">
                          Download Capacity
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="lb-download-capacity"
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
                        <label htmlFor="lb-upload-capacity" className="block text-sm font-medium text-foreground mb-1.5">
                          Upload Capacity
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="lb-upload-capacity"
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
            )}

            {/* TAB: FICHA Y TOPOLOGÍA */}
            {tab === 'topology' && (
              isEdit ? (
                <div className="space-y-5 animate-fade-in">
                  <NetworkIdentityPanel
                    kind="load_balancer"
                    device={loadBalancer!}
                    isAdmin
                    onIdentitySaved={({ lan_ip, access_type }) => {
                      setValue('lan_ip', lan_ip ?? '')
                      setValue('access_type', (access_type as LoadBalancerFormData['access_type']) ?? null)
                    }}
                  />
                  <TopologyTab
                    lb={{
                      ...DEFAULT_API_OPTIONS,
                      latitude: null,
                      longitude: null,
                      algorithm: 'pcc',
                      wan_links: [],
                      lan_links: [],
                      network_config: null,
                      last_applied_config: null,
                      last_script_source: null,
                      last_script_applied_at: null,
                      last_script_status: null,
                      alert_notifications: true,
                      alert_config: null,
                      ...loadBalancer!,
                    }}
                    interfaces={interfaces}
                  />
                </div>
              ) : (
                <DraftNetworkIdentityPanel
                  kind="load_balancer"
                  ip={watch('ip') ?? ''}
                  apiPort={Number(watch('api_port')) || 8728}
                  lanIp={watch('lan_ip')}
                  accessType={watch('access_type')}
                  onLanIpChange={(val) => setValue('lan_ip', val)}
                  onAccessTypeChange={(val) => setValue('access_type', val)}
                  isTesting={isTesting}
                  onRunTest={handleTest}
                  testResult={testResult}
                />
              )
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
      </div>
    </div>,
    document.body
  )
}
