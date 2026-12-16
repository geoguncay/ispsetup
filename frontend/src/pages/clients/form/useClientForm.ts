import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useForm, Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import { listAccessPoints, type AccessPointDevice } from '@/services/accessPoints'
import { EQUIPMENT_KITS, newKitItem } from './equipmentKits'
import { getBillingDueDateSettings, getCatalogSettings } from '@/services/systemSettings'
import { useAuthStore } from '@/stores/authStore'
import { offeredPlans } from '@/lib/plans'
import { useSignupTerms } from './signupTerms'
import {
  clientSchema, DEFAULT_CENTER, DEFAULT_CUTOFF_DATES, STEP_FIELDS,
  type ClientFormData, type FormClient, type FormCustomService, type FormPlan, type FormRouter,
  type InventoryItemOption, type NextInvoicePreview, type SelectedInventoryItem, type StepId,
} from './schema'

interface UseClientFormArgs {
  open: boolean
  client?: FormClient | null
  onSuccess: () => void
}

/** Estado, catálogos, cálculos y mutaciones del modal de cliente. Los pasos y la carcasa solo pintan. */
export function useClientForm({ open, client, onSuccess }: UseClientFormArgs) {
  const isEdit = !!client
  const queryClient = useQueryClient()
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [invoiceGenMessage, setInvoiceGenMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [step, setStep] = useState<StepId>(1)
  // "Guardar y crear otro": al terminar, el modal sigue abierto con un formulario en blanco.
  const keepOpenRef = useRef(false)
  const [formVersion, setFormVersion] = useState(0)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [planChangeMode, setPlanChangeMode] = useState<'immediate' | 'next_period'>('immediate')

  // Estado para equipos de inventario asignados
  const [selectedInventoryItems, setSelectedInventoryItems] = useState<SelectedInventoryItem[]>([])
  const initialInventoryItemsRef = useRef<string>('[]')

  // Estado para el buscador de servicios adicionales
  const [serviceSearch, setServiceSearch] = useState('')
  const [showServiceDropdown, setShowServiceDropdown] = useState(false)

  // Catálogos (métodos de pago, fechas de corte) desde Ajustes → Método de Pago / Fechas de Corte
  const { data: catalogSettings } = useQuery({
    queryKey: ['catalog-settings'],
    queryFn: getCatalogSettings,
    enabled: open,
    staleTime: 5 * 60 * 1000,
  })
  const cutoffDates = catalogSettings?.cutoff_dates?.length ? catalogSettings.cutoff_dates : DEFAULT_CUTOFF_DATES

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isDirty },
  } = useForm<ClientFormData>({
    resolver: zodResolver(clientSchema) as unknown as Resolver<ClientFormData>,
  })

  // Ver valores de lat/lng en tiempo real
  const latVal = watch('latitude')
  const lngVal = watch('longitude')
  const watchDocType = watch('document_type')
  const watchCedula = watch('cedula')
  const watchMedium = watch('medium')

  useEffect(() => {
    if (watchCedula) {
      setValue('document_type', watchCedula.length === 13 ? 'ruc' : 'cedula')
    }
  }, [watchCedula, setValue])

  // Obtener Routers
  const { data: routers = [] } = useQuery<FormRouter[]>({
    queryKey: ['routers-form'],
    queryFn: async () => {
      const { data } = await api.get('/routers')
      return data
    },
    enabled: open,
  })

  // Obtener APs activos al abrir el modal para tenerlos listos al seleccionar Radioenlace
  const {
    data: accessPoints = [],
    isLoading: loadingAccessPoints,
    isError: accessPointsError,
  } = useQuery<AccessPointDevice[]>({
    queryKey: ['access-points-form'],
    queryFn: () => listAccessPoints(),
    enabled: open,
  })

  // Obtener Planes
  const { data: allPlans = [] } = useQuery<FormPlan[]>({
    queryKey: ['plans-form'],
    queryFn: async () => {
      const { data } = await api.get('/plans')
      return data
    },
    enabled: open,
  })
  // Solo los planes que se ofrecen (los ocultos, solo a administradores); el plan actual del cliente
  // se conserva aunque esté descontinuado.
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin')
  const plans = useMemo(
    () => offeredPlans(allPlans, { isAdmin, keepId: client?.plan_activo?.id }),
    [allPlans, isAdmin, client?.plan_activo?.id],
  )

  // El <select> de plan se resetea (reset()) antes de que /plans termine de cargar, así que
  // el <option> del plan actual del cliente todavía no existe en el DOM y el navegador no
  // puede seleccionarlo (queda visualmente vacío aunque el valor del formulario sea correcto).
  // Al terminar de cargar los planes, se vuelve a fijar explícitamente para que se vea marcado.
  useEffect(() => {
    if (open && isEdit && client && plans.length > 0) {
      setValue('plan_id', client.plan_activo?.id ?? '')
    }
  }, [open, isEdit, client, plans.length, setValue])

  // Obtener artículos de inventario para asignar
  const { data: inventoryItems = [] } = useQuery<InventoryItemOption[]>({
    queryKey: ['inventory-form'],
    queryFn: async () => {
      const { data } = await api.get('/inventory')
      return data
    },
    enabled: open,
  })

  // Obtener Servicios Adicionales
  const { data: customServices = [] } = useQuery<FormCustomService[]>({
    queryKey: ['custom-services-form'],
    queryFn: async () => {
      const { data } = await api.get('/custom-services')
      return data.filter((cs: FormCustomService) => cs.active)
    },
    enabled: open,
  })

  // Reglas de vencimiento de facturas (Ajustes → Facturación), usadas por el simulador
  const { data: dueDateSettings } = useQuery({
    queryKey: ['billing-due-date-settings'],
    queryFn: getBillingDueDateSettings,
    enabled: open,
    staleTime: 5 * 60 * 1000,
  })

  // Facturación Proyectada real (cliente ya existente con plan contratado):
  // reemplaza al simulador cuando hay datos reales de facturación que mostrar,
  // y avanza sola al siguiente periodo una vez que la actual se paga.
  const { data: invoicePreview } = useQuery({
    queryKey: ['client-next-invoice-preview', client?.id],
    queryFn: async () => {
      const { data } = await api.get(`/clients/${client!.id}/next-invoice-preview`)
      return data as NextInvoicePreview
    },
    enabled: open && isEdit && !!client?.plan_activo,
  })

  const selectedPlanId = watch('plan_id')
  const selectedCustomServiceIds = watch('custom_service_ids') || []

  // Detalle y cálculo (prorrateo) del cambio de plan seleccionado, antes de confirmar
  const isChangingPlan = isEdit && !!client?.plan_activo && !!selectedPlanId && selectedPlanId !== client.plan_activo.id
  const { data: planChangePreview, isFetching: isLoadingPlanChangePreview } = useQuery({
    queryKey: ['plan-change-preview', client?.id, selectedPlanId],
    queryFn: async () => {
      const { data } = await api.get(`/clients/${client!.id}/plan-change-preview`, { params: { plan_id: selectedPlanId } })
      return data
    },
    enabled: open && isChangingPlan,
  })

  // Detecta cambios reales en el modal (campos del formulario + equipos asignados)
  // para resaltar el botón Guardar solo cuando hay algo que persistir.
  // Los equipos sugeridos del kit sin artículo elegido no cuentan como cambio.
  const inventoryItemsChanged = JSON.stringify(selectedInventoryItems.filter((i) => i.inventory_item_id)) !== initialInventoryItemsRef.current
  const hasChanges = isDirty || inventoryItemsChanged

  const activePlanPrice = selectedPlanId
    ? plans.find((p) => p.id === selectedPlanId)?.price || 0
    : client?.plan_activo
      ? client.plan_activo.price
      : 0

  const recurringCustomServicesPrice = selectedCustomServiceIds.reduce((sum, csId) => {
    const cs = customServices.find((s) => s.id === csId)
    return sum + (cs && cs.recurring ? Number(cs.price) : 0)
  }, 0)

  const oneTimeCustomServicesPrice = selectedCustomServiceIds.reduce((sum, csId) => {
    const cs = customServices.find((s) => s.id === csId)
    return sum + (cs && !cs.recurring ? Number(cs.price) : 0)
  }, 0)

  // Promoción e instalación del alta y vista previa de facturación calculada en el servidor (solo altas).
  const signup = useSignupTerms({
    open, isEdit, formVersion,
    planId: selectedPlanId,
    serviceIds: selectedCustomServiceIds,
    billingStart: watch('billing_start'),
    billingPeriodStartDay: watch('billing_period_start_day'),
    routerId: watch('router_id'),
    medium: watch('medium'),
  })

  const watchDiaPago = watch('dia_pago')
  const watchCreatedAt = watch('created_at')
  const watchBillingStart = watch('billing_start')
  const watchBillingPeriodStartDay = watch('billing_period_start_day')
  const watchBillingType = watch('billing_type')
  const watchInvoiceAdvanceDays = watch('invoice_advance_days')
  const watchSeparateProration = watch('separate_proration')

  const getSimulation = () => {
    const startStr = watchBillingStart || new Date().toISOString().split('T')[0]
    const startDay = Number(watchBillingPeriodStartDay) || 1
    const billingType = watchBillingType || 'forward'
    const advanceDays = Number(watchInvoiceAdvanceDays) || 0
    const separateProration = !!watchSeparateProration

    const planPrice = Number(activePlanPrice) || 0
    const planName = selectedPlanId
      ? plans.find((p) => p.id === selectedPlanId)?.name || 'Plan Contratado'
      : client?.plan_activo?.name || 'Plan Contratado'

    const formatDate = (date: Date) => {
      const day = String(date.getDate()).padStart(2, '0')
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const year = date.getFullYear()
      return `${day}/${month}/${year}`
    }

    const addDays = (date: Date, days: number) => {
      const d = new Date(date.getTime())
      d.setDate(d.getDate() + days)
      return d
    }

    // Replica la regla de vencimiento configurada en Ajustes → Facturación (backend: billing.py _resolve_due_date)
    const resolveDueDate = (creationDate: Date) => {
      const mode = dueDateSettings?.billing_due_mode || 'fixed_term'
      if (mode === 'cutoff_date') {
        const lastDayOfMonth = new Date(creationDate.getFullYear(), creationDate.getMonth() + 1, 0).getDate()
        const day = Math.min(startDay, lastDayOfMonth)
        let dueDate = new Date(creationDate.getFullYear(), creationDate.getMonth(), day)
        if (dueDate.getTime() < new Date(creationDate.getFullYear(), creationDate.getMonth(), creationDate.getDate()).getTime()) {
          const nextMonth = creationDate.getMonth() + 1
          const nextYear = creationDate.getFullYear() + (nextMonth > 11 ? 1 : 0)
          const nextMNormalized = nextMonth > 11 ? 0 : nextMonth
          const lastDayNext = new Date(nextYear, nextMNormalized + 1, 0).getDate()
          dueDate = new Date(nextYear, nextMNormalized, Math.min(startDay, lastDayNext))
        }
        return dueDate
      }
      const graceDays = dueDateSettings?.billing_default_grace_days ?? 10
      return addDays(creationDate, graceDays)
    }

    const parts = startStr.split('-')
    const startY = Number(parts[0])
    const startM = Number(parts[1]) - 1
    const startD = Number(parts[2])

    const D_start = new Date(startY, startM, startD)

    let periodStart = new Date(startY, startM, Math.min(startDay, new Date(startY, startM + 1, 0).getDate()))
    if (D_start < periodStart) {
      const prevM = startM - 1
      const prevY = prevM < 0 ? startY - 1 : startY
      const prevMNormalized = prevM < 0 ? 11 : prevM
      periodStart = new Date(prevY, prevMNormalized, Math.min(startDay, new Date(prevY, prevMNormalized + 1, 0).getDate()))
    }

    const nextM = periodStart.getMonth() + 1
    const nextY = periodStart.getFullYear() + (nextM > 11 ? 1 : 0)
    const nextMNormalized = nextM > 11 ? 0 : nextM
    const periodNextStart = new Date(nextY, nextMNormalized, Math.min(startDay, new Date(nextY, nextMNormalized + 1, 0).getDate()))

    const periodEnd = new Date(periodNextStart.getTime() - 24 * 60 * 60 * 1000)

    const normalDays = Math.round((periodEnd.getTime() - periodStart.getTime()) / (24 * 60 * 60 * 1000)) + 1
    const proratedDays = Math.round((periodEnd.getTime() - D_start.getTime()) / (24 * 60 * 60 * 1000)) + 1

    const ratio = Math.max(0, Math.min(1, proratedDays / normalDays))
    const proratedPlanPrice = planPrice * ratio
    const proratedRecurringServicesPrice = recurringCustomServicesPrice * ratio

    let firstInvoice: {
      periodoDesde: string
      periodoHasta: string
      nombrePlan: string
      monto: number
      fechaCreacion: string
      fechaVencimiento: string
    }

    let nextInvoice: {
      periodoDesde: string
      periodoHasta: string
      nombrePlan: string
      monto: number
      fechaCreacion: string
      fechaVencimiento: string
    }

    const isProrated = D_start.getTime() > periodStart.getTime() && ratio < 1.0

    if (isProrated) {
      if (separateProration) {
        const firstMonto = proratedPlanPrice + proratedRecurringServicesPrice + oneTimeCustomServicesPrice

        let creationDate: Date
        if (billingType === 'forward') {
          creationDate = D_start
        } else {
          creationDate = periodNextStart
        }
        const finalCreationDate = addDays(creationDate, -advanceDays)
        const dueDate = resolveDueDate(finalCreationDate)

        firstInvoice = {
          periodoDesde: formatDate(D_start),
          periodoHasta: formatDate(periodEnd),
          nombrePlan: planName,
          monto: Number(firstMonto.toFixed(2)),
          fechaCreacion: formatDate(finalCreationDate),
          fechaVencimiento: formatDate(dueDate),
        }

        const nextMonto = planPrice + recurringCustomServicesPrice

        let nextCreationDate: Date
        if (billingType === 'forward') {
          nextCreationDate = periodNextStart
        } else {
          const nextNextM = periodNextStart.getMonth() + 1
          const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
          const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
          nextCreationDate = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
        }
        const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
        const nextDueDate = resolveDueDate(finalNextCreationDate)

        const nextNextM = periodNextStart.getMonth() + 1
        const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
        const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
        const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
        const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

        nextInvoice = {
          periodoDesde: formatDate(periodNextStart),
          periodoHasta: formatDate(nextPeriodEnd),
          nombrePlan: planName,
          monto: Number(nextMonto.toFixed(2)),
          fechaCreacion: formatDate(finalNextCreationDate),
          fechaVencimiento: formatDate(nextDueDate),
        }
      } else {
        const nextNextM = periodNextStart.getMonth() + 1
        const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
        const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
        const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
        const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

        const firstMonto = proratedPlanPrice + proratedRecurringServicesPrice + planPrice + recurringCustomServicesPrice + oneTimeCustomServicesPrice

        let creationDate: Date
        if (billingType === 'forward') {
          creationDate = D_start
        } else {
          creationDate = periodNextNextStart
        }
        const finalCreationDate = addDays(creationDate, -advanceDays)
        const dueDate = resolveDueDate(finalCreationDate)

        firstInvoice = {
          periodoDesde: formatDate(D_start),
          periodoHasta: formatDate(nextPeriodEnd),
          nombrePlan: planName,
          monto: Number(firstMonto.toFixed(2)),
          fechaCreacion: formatDate(finalCreationDate),
          fechaVencimiento: formatDate(dueDate),
        }

        const nextMonto = planPrice + recurringCustomServicesPrice

        let nextCreationDate: Date
        if (billingType === 'forward') {
          nextCreationDate = periodNextNextStart
        } else {
          const n3M = periodNextNextStart.getMonth() + 1
          const n3Y = periodNextNextStart.getFullYear() + (n3M > 11 ? 1 : 0)
          const n3MNormalized = n3M > 11 ? 0 : n3M
          nextCreationDate = new Date(n3Y, n3MNormalized, Math.min(startDay, new Date(n3Y, n3MNormalized + 1, 0).getDate()))
        }
        const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
        const nextDueDate = resolveDueDate(finalNextCreationDate)

        const n3M = periodNextNextStart.getMonth() + 1
        const n3Y = periodNextNextStart.getFullYear() + (n3M > 11 ? 1 : 0)
        const n3MNormalized = n3M > 11 ? 0 : n3M
        const periodN3Start = new Date(n3Y, n3MNormalized, Math.min(startDay, new Date(n3Y, n3MNormalized + 1, 0).getDate()))
        const nextNextPeriodEnd = new Date(periodN3Start.getTime() - 24 * 60 * 60 * 1000)

        nextInvoice = {
          periodoDesde: formatDate(periodNextNextStart),
          periodoHasta: formatDate(nextNextPeriodEnd),
          nombrePlan: planName,
          monto: Number(nextMonto.toFixed(2)),
          fechaCreacion: formatDate(finalNextCreationDate),
          fechaVencimiento: formatDate(nextDueDate),
        }
      }
    } else {
      const firstMonto = planPrice + recurringCustomServicesPrice + oneTimeCustomServicesPrice

      let creationDate: Date
      if (billingType === 'forward') {
        creationDate = D_start
      } else {
        creationDate = periodNextStart
      }
      const finalCreationDate = addDays(creationDate, -advanceDays)
      const dueDate = resolveDueDate(finalCreationDate)

      firstInvoice = {
        periodoDesde: formatDate(D_start),
        periodoHasta: formatDate(periodEnd),
        nombrePlan: planName,
        monto: Number(firstMonto.toFixed(2)),
        fechaCreacion: formatDate(finalCreationDate),
        fechaVencimiento: formatDate(dueDate),
      }

      const nextMonto = planPrice + recurringCustomServicesPrice
      let nextCreationDate: Date
      if (billingType === 'forward') {
        nextCreationDate = periodNextStart
      } else {
        const nextNextM = periodNextStart.getMonth() + 1
        const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
        const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
        nextCreationDate = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
      }
      const finalNextCreationDate = addDays(nextCreationDate, -advanceDays)
      const nextDueDate = resolveDueDate(finalNextCreationDate)

      const nextNextM = periodNextStart.getMonth() + 1
      const nextNextY = periodNextStart.getFullYear() + (nextNextM > 11 ? 1 : 0)
      const nextNextMNormalized = nextNextM > 11 ? 0 : nextNextM
      const periodNextNextStart = new Date(nextNextY, nextNextMNormalized, Math.min(startDay, new Date(nextNextY, nextNextMNormalized + 1, 0).getDate()))
      const nextPeriodEnd = new Date(periodNextNextStart.getTime() - 24 * 60 * 60 * 1000)

      nextInvoice = {
        periodoDesde: formatDate(periodNextStart),
        periodoHasta: formatDate(nextPeriodEnd),
        nombrePlan: planName,
        monto: Number(nextMonto.toFixed(2)),
        fechaCreacion: formatDate(finalNextCreationDate),
        fechaVencimiento: formatDate(nextDueDate),
      }
    }

    return {
      firstInvoice,
      nextInvoice,
    }
  }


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

  useEffect(() => {
    if (open) {
      setStep(1)
      setErrorMessage(null)
      setInvoiceGenMessage(null)
      setPlanChangeMode('immediate')
      const today = new Date()
      const yyyy = today.getFullYear()
      const mm = String(today.getMonth() + 1).padStart(2, '0')
      const dd = String(today.getDate()).padStart(2, '0')
      const todayStr = `${yyyy}-${mm}-${dd}`

      if (client) {
        reset({
          id: client.id,
          last_name: client.last_name ?? '',
          first_name: client.first_name ?? '',
          full_name: client.full_name,
          document_type: client.cedula?.length === 13 ? 'ruc' : 'cedula',
          cedula: client.cedula,
          phone: client.phone ?? '',
          address: client.address,
          latitude: client.latitude,
          longitude: client.longitude,
          router_id: client.router_id,
          access_point_id: client.access_point_id ?? '',
          access_method: client.access_method,
          medium: (client.medium as 'radio' | 'fiber' | 'unspecified') ?? 'unspecified',
          plan_id: client.plan_activo?.id ?? '',
          active: client.active,
          ip: client.static_ip?.ip ?? '',
          mac: client.static_ip?.mac ?? '',
          notes_ip: client.static_ip?.notes ?? '',
          ppp_username: client.pppoe_secret?.ppp_username ?? '',
          ppp_password: client.pppoe_secret?.ppp_password ?? '',
          profile_id: client.pppoe_secret?.profile_id ?? '',
          email: client.email ?? '',
          created_at: client.created_at ? client.created_at.split('T')[0] : todayStr,
          billing_start: client.billing_start
            ? client.billing_start.split('T')[0]
            : (client.created_at ? client.created_at.split('T')[0] : todayStr),
          billing_period_start_day: client.billing_period_start_day ?? 1,
          invoice_advance_days: client.invoice_advance_days ?? 0,
          billing_type: client.billing_type ?? 'forward',
          auto_apply_payment: client.auto_apply_payment ?? true,
          auto_approve_send: client.auto_approve_send ?? true,
          stop_billing_when_suspended: client.stop_billing_when_suspended ?? true,
          use_auto_credit: client.use_auto_credit ?? true,
          separate_proration: client.separate_proration ?? true,
          dia_pago: (() => {
            if (!client.billing_period_start_day || !client.created_at) return 'registro'
            const createdDay = new Date(client.created_at.split('T')[0] + 'T12:00:00').getDate()
            return client.billing_period_start_day === createdDay ? 'registro' : String(client.billing_period_start_day)
          })(),
          custom_service_ids: client.custom_services?.map((cs: any) => cs.id) ?? [],
        })
        {
          const initialItems = (client as any).inventory_items?.map((a: any) => ({
            inventory_item_id: a.inventory_item_id,
            item_name: a.item_name ?? '',
            item_code: a.item_code ?? '',
            slot: '',
            quantity: a.quantity ?? 1,
            serial_number: a.serial_number ?? '',
            mac: a.mac ?? '',
            ip_address: a.ip_address ?? '',
            uses_client_ip: !!a.uses_client_ip,
            snmp_enabled: !!a.snmp_enabled,
            notes: a.notes ?? '',
          })) ?? []
          setSelectedInventoryItems(initialItems)
          initialInventoryItemsRef.current = JSON.stringify(initialItems)
        }
      } else {
        reset({
          id: undefined,
          last_name: '',
          first_name: '',
          full_name: '',
          document_type: 'cedula',
          cedula: '',
          phone: '',
          address: '',
          latitude: null,
          longitude: null,
          router_id: '',
          access_point_id: '',
          access_method: 'static',
          medium: '',
          plan_id: '',
          active: true,
          ip: '',
          mac: '',
          notes_ip: '',
          ppp_username: '',
          ppp_password: '',
          profile_id: '',
          email: '',
          created_at: todayStr,
          billing_start: todayStr,
          billing_period_start_day: 1,
          invoice_advance_days: 0,
          billing_type: 'forward',
          auto_apply_payment: true,
          auto_approve_send: true,
          stop_billing_when_suspended: true,
          use_auto_credit: true,
          separate_proration: true,
          dia_pago: 'registro',
          custom_service_ids: [],
        })
        setSelectedInventoryItems([])
        initialInventoryItemsRef.current = '[]'
        handleGetLocation()
      }
    }
  }, [open, client, reset, setValue, handleGetLocation, formVersion])

  // Al cerrar el modal se descarta el aviso de "guardado" y el contador de reinicios.
  useEffect(() => {
    if (!open) {
      setSavedMessage(null)
      setFormVersion(0)
    }
  }, [open])

  const saveMutation = useMutation({
    mutationFn: async (data: ClientFormData) => {
      const payload = { ...data } as any
      payload.full_name = `${payload.last_name || ''} ${payload.first_name || ''}`.trim()
      if (!payload.custom_service_ids) {
        payload.custom_service_ids = []
      }
      payload.inventory_items = selectedInventoryItems.filter(item => item.inventory_item_id).map(item => ({
        inventory_item_id: item.inventory_item_id,
        quantity: item.quantity,
        serial_number: item.serial_number || null,
        mac: item.mac || null,
        ip_address: item.uses_client_ip ? null : (item.ip_address.trim() || null),
        uses_client_ip: item.uses_client_ip,
        snmp_enabled: item.snmp_enabled,
        notes: item.notes || null,
      }))
      delete payload.document_type
      delete payload.dia_pago

      if (!payload.plan_id) delete payload.plan_id
      payload.access_point_id = payload.medium === 'radio' ? (payload.access_point_id || null) : null
      if (payload.latitude === 0 || isNaN(Number(payload.latitude))) payload.latitude = null
      if (payload.longitude === 0 || isNaN(Number(payload.longitude))) payload.longitude = null

      const phoneStr = payload.phone as string | null | undefined
      if (!phoneStr || phoneStr.trim() === '') {
        payload.phone = null
      }

      const emailStr = payload.email as string | null | undefined
      if (!emailStr || emailStr.trim() === '') {
        payload.email = null
      }

      const createdAtStr = payload.created_at as string | null | undefined
      if (!createdAtStr || createdAtStr.trim() === '') {
        delete payload.created_at
      } else {
        payload.created_at = `${createdAtStr}T12:00:00`
      }

      const billingStartStr = payload.billing_start as string | null | undefined
      if (!billingStartStr || billingStartStr.trim() === '') {
        payload.billing_start = null
      } else {
        payload.billing_start = `${billingStartStr}T12:00:00`
      }

      if (payload.access_method === 'pppoe') {
        payload.ip = null
        payload.mac = null
        payload.notes_ip = null
      } else {
        payload.mac = null
        const notesIpStr = payload.notes_ip as string | null | undefined
        if (!notesIpStr || notesIpStr.trim() === '') payload.notes_ip = null
        payload.ppp_username = null
        payload.ppp_password = null
        payload.profile_id = null
      }

      if (isEdit) {
        const currentPlanId = client?.plan_activo?.id ?? ''
        const planIdToAssign = (payload.plan_id && payload.plan_id !== currentPlanId) ? payload.plan_id : null
        delete payload.plan_id
        await api.put(`/clients/${client!.id}`, payload)
        if (planIdToAssign) {
          // Sin plan activo previo (primera asignación): siempre inmediato, sin prorrateo posible.
          const mode = client?.plan_activo ? planChangeMode : 'immediate'
          await api.post(`/clients/${client!.id}/assign-plan`, null, { params: { plan_id: planIdToAssign, mode } })
        }
      } else {
        if (signup.missingReason) {
          throw { response: { data: { detail: 'Indica el motivo del cambio en el monto de la instalación (paso Plan).' } } }
        }
        Object.assign(payload, signup.payload())
        await api.post('/clients', payload)
      }
    },
    onSuccess: (_result, data) => {
      queryClient.invalidateQueries({ queryKey: ['access-points'] })
      queryClient.invalidateQueries({ queryKey: ['access-point'] })
      queryClient.invalidateQueries({ queryKey: ['map-links'] })
      if (keepOpenRef.current && !isEdit) {
        keepOpenRef.current = false
        queryClient.invalidateQueries({ queryKey: ['clients'] })
        setSavedMessage(`Cliente "${`${data.last_name} ${data.first_name}`.trim()}" registrado. Puedes registrar otro.`)
        setFormVersion((v) => v + 1)
        return
      }
      onSuccess()
    },
    onError: (err: unknown) => {
      keepOpenRef.current = false
      const errorResponse = err as { response?: { data?: { detail?: string } } }
      const msg = errorResponse?.response?.data?.detail || 'Error al guardar el cliente'
      setErrorMessage(typeof msg === 'string' ? msg : JSON.stringify(msg))
    },
  })

  // Genera de inmediato la factura del periodo vigente (botón "Generar Factura"
  // en Facturación Proyectada), sin esperar al día/hora de Ajustes > Facturación.
  const generateInvoiceMutation = useMutation({
    mutationFn: async () => {
      const { data } = await api.post(`/clients/${client!.id}/generate-invoice`)
      return data
    },
    onSuccess: (invoice: { period: string; amount: number }) => {
      setInvoiceGenMessage({
        type: 'success',
        text: `Factura del periodo ${invoice.period} generada por $${Number(invoice.amount).toFixed(2)}.`,
      })
      queryClient.invalidateQueries({ queryKey: ['client-invoices', client!.id] })
      queryClient.invalidateQueries({ queryKey: ['invoices'] })
      queryClient.invalidateQueries({ queryKey: ['client-next-invoice-preview', client!.id] })
    },
    onError: (err: unknown) => {
      const errorResponse = err as { response?: { data?: { detail?: string } } }
      const msg = errorResponse?.response?.data?.detail || 'Error al generar la factura'
      setInvoiceGenMessage({ type: 'error', text: typeof msg === 'string' ? msg : JSON.stringify(msg) })
    },
  })

  // Kit sugerido: al elegir el medio se ofrece su equipo principal (antena u ONU) como fila opcional.
  // Solo si el cliente aún no tiene equipos reales; una fila sin artículo elegido no se guarda.
  useEffect(() => {
    if (!open) return
    setSelectedInventoryItems((prev) => {
      if (prev.some((item) => item.inventory_item_id)) return prev
      const kit = watchMedium === 'radio' || watchMedium === 'fiber' ? EQUIPMENT_KITS[watchMedium] : null
      const wanted = kit ? [newKitItem(kit.main.label)] : []
      const same = prev.length === wanted.length && prev.every((item, i) => item.slot === wanted[i].slot)
      return same ? prev : wanted
    })
  }, [open, watchMedium])

  // Coordenadas iniciales para render del Marker
  const mapCenter: [number, number] = latVal && lngVal ? [latVal, lngVal] : DEFAULT_CENTER
  // Pasos con errores de validación (marcan la pestaña) y salto al primero al fallar el envío.
  const stepIds = Object.keys(STEP_FIELDS).map(Number) as StepId[]
  const stepsWithErrors = stepIds.filter((id) => STEP_FIELDS[id].some((field) => field in errors))

  const onFormError = (formErrors: Record<string, unknown>) => {
    const errorKeys = Object.keys(formErrors)
    const target = stepIds.find((id) => STEP_FIELDS[id].some((field) => errorKeys.includes(field)))
    if (target) setStep(target)
  }

  // Cédula/RUC ya registrada (aviso, no bloquea): se consulta con la identificación completa y válida.
  const [debouncedCedula, setDebouncedCedula] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedCedula(watchCedula ?? ''), 400)
    return () => clearTimeout(timer)
  }, [watchCedula])
  const cedulaLooksComplete = debouncedCedula.length === 10 || debouncedCedula.length === 13
  const { data: cedulaMatches = [] } = useQuery<Array<{ id: string; full_name: string; cedula: string }>>({
    queryKey: ['client-cedula-check', debouncedCedula],
    queryFn: async () => {
      const { data } = await api.get('/clients', { params: { search: debouncedCedula, limit: 5 } })
      return data.items
    },
    enabled: open && cedulaLooksComplete,
    staleTime: 30_000,
  })
  const duplicateClient = cedulaLooksComplete
    ? cedulaMatches.find((c) => c.cedula === debouncedCedula && c.id !== client?.id) ?? null
    : null

  return {
    isEdit,
    client,
    errorMessage,
    setErrorMessage,
    invoiceGenMessage,
    setInvoiceGenMessage,
    step,
    setStep,
    planChangeMode,
    setPlanChangeMode,
    selectedInventoryItems,
    setSelectedInventoryItems,
    serviceSearch,
    setServiceSearch,
    showServiceDropdown,
    setShowServiceDropdown,
    cutoffDates,
    register,
    handleSubmit,
    setValue,
    watch,
    errors,
    latVal,
    lngVal,
    watchDocType,
    watchCedula,
    routers,
    accessPoints,
    loadingAccessPoints,
    accessPointsError,
    watchMedium,
    plans,
    inventoryItems,
    customServices,
    dueDateSettings,
    invoicePreview,
    selectedPlanId,
    selectedCustomServiceIds,
    isChangingPlan,
    planChangePreview,
    isLoadingPlanChangePreview,
    hasChanges,
    activePlanPrice,
    recurringCustomServicesPrice,
    oneTimeCustomServicesPrice,
    watchDiaPago,
    watchCreatedAt,
    watchBillingStart,
    watchBillingPeriodStartDay,
    watchBillingType,
    watchInvoiceAdvanceDays,
    watchSeparateProration,
    getSimulation,
    signup,
    handleGetLocation,
    saveMutation,
    generateInvoiceMutation,
    onFormError,
    mapCenter,
    keepOpenRef,
    savedMessage,
    setSavedMessage,
    stepsWithErrors,
    duplicateClient,
    isDirty,
  }
}

export type ClientFormCtx = ReturnType<typeof useClientForm>
