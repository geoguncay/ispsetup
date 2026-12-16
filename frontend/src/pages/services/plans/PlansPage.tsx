/**
 * PlansPage — catálogo de planes de internet: datos comerciales (estado, categoría, medio, permanencia,
 * instalación sugerida, reconexión, impuesto), velocidad y ráfaga, y política de uso justo.
 */
import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Trash2, Edit2, Zap, ArrowDown, ArrowUp, X, PlusCircle, SlidersHorizontal, Gauge, Star, CalendarClock, Wrench } from 'lucide-react'
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getFiscalSettings } from '@/services/systemSettings'
import { computePriceBreakdown } from '@/lib/pricing'
import {
  effectiveTaxRate, MEDIUM_LABELS, PLAN_CATEGORY_LABELS, PLAN_STATUS_LABELS,
  type Medium, type PlanCategory, type PlanStatus,
} from '@/lib/plans'
import { BurstEditor } from './BurstEditor'
import { burstErrors } from './burst'
import { Badge, Checkbox, ConfirmDelete, ErrorBox, Field, FilterChips, FormActions, Modal, Tabs, type BadgeTone } from '../shared'
import { apiError } from '../format'
import { ApplyChangeDialog } from '../changes/ApplyChangeDialog'
import { OpenChangeNote } from '../changes/OpenChangeNote'
import { invalidateChanges, scheduledChanges, useCancelChange, useOpenChanges, type ApplyOptions } from '../changes/changes'

interface Plan {
  id: string
  name: string
  speed_down_mbps: number
  speed_up_mbps: number
  price: number
  price_includes_tax?: boolean
  created_at: string
  speed_down_kbps?: number
  speed_up_kbps?: number
  description?: string
  burst_threshold_down_kbps?: number | null
  burst_threshold_up_kbps?: number | null
  burst_limit_down_kbps?: number | null
  burst_limit_up_kbps?: number | null
  burst_time_seconds?: number | null
  address_list?: string | null
  parent?: string | null
  fup_enabled?: boolean
  fup_threshold_gb?: number | null
  fup_reduction_type?: 'percentage' | 'fixed' | null
  fup_reduction_percent?: number | null
  fup_reduction_down_kbps?: number | null
  fup_reduction_up_kbps?: number | null
  status: PlanStatus
  category: PlanCategory
  medium: Medium | null
  commitment_months: number | null
  default_installation_type_id: string | null
  default_installation_type_name: string | null
  reconnection_fee: number | null
  tax_rate: number | null
  sri_code: string | null
  sort_order: number
  highlight: boolean
  active_clients?: number
  suspended_clients?: number
}

interface InstallationOption {
  id: string
  name: string
  mode: 'paid' | 'free_commitment'
  price: number
  active: boolean
}

const optionalNumber = z.coerce.number().min(0).optional().nullable().or(z.literal('').transform(() => null))

// Vacío o 0 significa "sin dato": el backend exige >= 1 o nulo.
const burstNumber = z.preprocess(
  (value) => (value === '' || value == null || Number(value) === 0 ? null : value),
  z.coerce.number().min(1).nullable(),
).optional()

/** Número opcional: vacío = null (no 0). */
const nullableNumber = (min: number, max: number, message: string) => z.preprocess(
  (value) => (value === '' || value == null || Number.isNaN(Number(value)) ? null : Number(value)),
  z.number().min(min, message).max(max, message).nullable(),
)

const emptyToNull = (value: unknown) => (value === '' || value == null ? null : value)

const planSchema = z.object({
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  description: z.string().max(255).optional().or(z.literal('')),
  status: z.enum(['active', 'discontinued', 'hidden']),
  category: z.enum(['residential', 'business', 'other']),
  medium: z.preprocess(emptyToNull, z.enum(['fiber', 'radio']).nullable()),
  sort_order: z.coerce.number().int().min(0).max(9999),
  highlight: z.boolean().default(false),
  price: z.coerce.number().min(0.01, 'Mínimo $0.01'),
  price_includes_tax: z.boolean().default(true),
  tax_rate: nullableNumber(0, 100, 'Entre 0 y 100'),
  commitment_months: nullableNumber(1, 60, 'Entre 1 y 60 meses'),
  default_installation_type_id: z.preprocess(emptyToNull, z.string().nullable()),
  reconnection_fee: nullableNumber(0, 10000, 'No puede ser negativo'),
  sri_code: z.preprocess(emptyToNull, z.string().max(25, 'Máximo 25 caracteres').nullable()),
  speed_down_kbps: z.coerce.number().min(1, 'Mínimo 1 Kbps'),
  speed_up_kbps: z.coerce.number().min(1, 'Mínimo 1 Kbps'),
  burst_threshold_down_kbps: optionalNumber,
  burst_threshold_up_kbps: optionalNumber,
  burst_limit_down_kbps: burstNumber,
  burst_limit_up_kbps: burstNumber,
  burst_time_seconds: burstNumber,
  fup_enabled: z.boolean().default(false),
  fup_threshold_gb: optionalNumber,
  fup_reduction_type: z.enum(['percentage', 'fixed']).optional().nullable(),
  fup_reduction_percent: optionalNumber,
  fup_reduction_down_kbps: optionalNumber,
  fup_reduction_up_kbps: optionalNumber,
}).superRefine((data, ctx) => {
  const burstProblems = burstErrors(data, Number(data.speed_down_kbps), Number(data.speed_up_kbps))
  if (burstProblems.length > 0) {
    ctx.addIssue({ path: ['burst_time_seconds'], code: 'custom', message: burstProblems[0] })
  }
  if (!data.fup_enabled) return
  if (!data.fup_threshold_gb || data.fup_threshold_gb <= 0) {
    ctx.addIssue({ path: ['fup_threshold_gb'], code: 'custom', message: 'Ingresa el consumo (GB) que activa la reducción' })
  }
  if (!data.fup_reduction_type) {
    ctx.addIssue({ path: ['fup_reduction_type'], code: 'custom', message: 'Selecciona cómo se reduce el ancho de banda' })
  } else if (data.fup_reduction_type === 'percentage') {
    if (!data.fup_reduction_percent || data.fup_reduction_percent <= 0) {
      ctx.addIssue({ path: ['fup_reduction_percent'], code: 'custom', message: 'Ingresa el porcentaje de reducción' })
    }
  } else if (data.fup_reduction_type === 'fixed') {
    if (!data.fup_reduction_down_kbps && !data.fup_reduction_up_kbps) {
      ctx.addIssue({ path: ['fup_reduction_down_kbps'], code: 'custom', message: 'Ingresa al menos una velocidad reducida' })
    }
  }
})

type PlanFormData = z.infer<typeof planSchema>
type FormTab = 'general' | 'price' | 'speed' | 'fup'

const TAB_FIELDS: Record<FormTab, (keyof PlanFormData)[]> = {
  general: ['name', 'description', 'status', 'category', 'medium', 'sort_order', 'highlight'],
  price: ['price', 'price_includes_tax', 'tax_rate', 'commitment_months', 'default_installation_type_id', 'reconnection_fee', 'sri_code'],
  speed: ['speed_down_kbps', 'speed_up_kbps', 'burst_threshold_down_kbps', 'burst_threshold_up_kbps', 'burst_limit_down_kbps', 'burst_limit_up_kbps', 'burst_time_seconds'],
  fup: ['fup_enabled', 'fup_threshold_gb', 'fup_reduction_type', 'fup_reduction_percent', 'fup_reduction_down_kbps', 'fup_reduction_up_kbps'],
}

const STATUS_TONES: Record<PlanStatus, BadgeTone> = { active: 'green', hidden: 'purple', discontinued: 'slate' }

const STATUS_HINTS: Record<PlanStatus, string> = {
  active: 'Se ofrece al registrar clientes y al cambiar de plan.',
  hidden: 'Solo los administradores pueden asignarlo (planes corporativos o a medida).',
  discontinued: 'Ya no se ofrece a nuevos clientes; los que lo tienen lo conservan.',
}

type StatusFilter = 'all' | PlanStatus

async function fetchPlans(): Promise<Plan[]> {
  const { data } = await api.get('/plans')
  return data
}

const toggleClass = "w-11 h-6 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"

const EMPTY_FORM: PlanFormData = {
  name: '',
  description: '',
  status: 'active',
  category: 'residential',
  medium: null,
  sort_order: 0,
  highlight: false,
  price: 15.0,
  price_includes_tax: true,
  tax_rate: null,
  commitment_months: null,
  default_installation_type_id: null,
  reconnection_fee: null,
  sri_code: null,
  speed_down_kbps: 20000,
  speed_up_kbps: 10000,
  burst_threshold_down_kbps: null,
  burst_threshold_up_kbps: null,
  burst_limit_down_kbps: null,
  burst_limit_up_kbps: null,
  burst_time_seconds: null,
  fup_enabled: false,
  fup_threshold_gb: null,
  fup_reduction_type: null,
  fup_reduction_percent: null,
  fup_reduction_down_kbps: null,
  fup_reduction_up_kbps: null,
}

function formatKbps(kbpsVal: unknown): string {
  const num = Number(kbpsVal)
  if (isNaN(num) || num <= 0) return '0 Mbps'
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)} Gbps`
  return `${(num / 1000).toFixed(2)} Mbps`
}

function hasAdvancedConfig(values: Partial<Pick<Plan, 'burst_threshold_down_kbps' | 'burst_threshold_up_kbps' | 'burst_limit_down_kbps' | 'burst_limit_up_kbps' | 'burst_time_seconds'>> | null) {
  if (!values) return false
  const isPositive = (v: unknown) => { const n = Number(v); return !isNaN(n) && n > 0 }
  return Boolean(
    isPositive(values.burst_threshold_down_kbps) || isPositive(values.burst_threshold_up_kbps) ||
    isPositive(values.burst_limit_down_kbps) || isPositive(values.burst_limit_up_kbps) || isPositive(values.burst_time_seconds),
  )
}

function formatFupSummary(plan: Plan): string | null {
  if (!plan.fup_enabled || !plan.fup_threshold_gb) return null
  if (plan.fup_reduction_type === 'percentage' && plan.fup_reduction_percent) {
    return `Reduce al ${plan.fup_reduction_percent}% tras ${plan.fup_threshold_gb} GB`
  }
  if (plan.fup_reduction_type === 'fixed' && (plan.fup_reduction_down_kbps || plan.fup_reduction_up_kbps)) {
    const down = plan.fup_reduction_down_kbps ? formatKbps(plan.fup_reduction_down_kbps) : '—'
    const up = plan.fup_reduction_up_kbps ? formatKbps(plan.fup_reduction_up_kbps) : '—'
    return `Reduce a ↓${down} / ↑${up} tras ${plan.fup_threshold_gb} GB`
  }
  return `Reduce velocidad tras ${plan.fup_threshold_gb} GB`
}

function planToForm(plan: Plan): PlanFormData {
  return {
    name: plan.name,
    description: plan.description || '',
    status: plan.status ?? 'active',
    category: plan.category ?? 'residential',
    medium: plan.medium ?? null,
    sort_order: plan.sort_order ?? 0,
    highlight: plan.highlight ?? false,
    price: plan.price,
    price_includes_tax: plan.price_includes_tax !== false,
    tax_rate: plan.tax_rate ?? null,
    commitment_months: plan.commitment_months ?? null,
    default_installation_type_id: plan.default_installation_type_id ?? null,
    reconnection_fee: plan.reconnection_fee ?? null,
    sri_code: plan.sri_code ?? null,
    speed_down_kbps: plan.speed_down_kbps || (plan.speed_down_mbps * 1000),
    speed_up_kbps: plan.speed_up_kbps || (plan.speed_up_mbps * 1000),
    burst_threshold_down_kbps: plan.burst_threshold_down_kbps ?? null,
    burst_threshold_up_kbps: plan.burst_threshold_up_kbps ?? null,
    burst_limit_down_kbps: plan.burst_limit_down_kbps ?? null,
    burst_limit_up_kbps: plan.burst_limit_up_kbps ?? null,
    burst_time_seconds: plan.burst_time_seconds ?? null,
    fup_enabled: plan.fup_enabled || false,
    fup_threshold_gb: plan.fup_threshold_gb ?? null,
    fup_reduction_type: plan.fup_reduction_type ?? null,
    fup_reduction_percent: plan.fup_reduction_percent ?? null,
    fup_reduction_down_kbps: plan.fup_reduction_down_kbps ?? null,
    fup_reduction_up_kbps: plan.fup_reduction_up_kbps ?? null,
  }
}

export function PlansPage() {
  const { user } = useAuthStore()
  const queryClient = useQueryClient()
  const isAdmin = user?.role === 'admin'

  const [dialogOpen, setDialogOpen] = useState(false)
  const [advancedModalOpen, setAdvancedModalOpen] = useState(false)
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null)
  const [tab, setTab] = useState<FormTab>('general')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  // Edición con cambio de precio o velocidad en un plan con clientes: se pregunta cuándo aplicarla.
  const [applyRequest, setApplyRequest] = useState<{ data: PlanFormData; changes: Record<string, unknown> } | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)

  const { data: plans = [], isLoading } = useQuery({ queryKey: ['plans'], queryFn: fetchPlans })

  const { data: installationTypes = [] } = useQuery<InstallationOption[]>({
    queryKey: ['installation-types'],
    queryFn: async () => (await api.get('/installation-types')).data,
    enabled: isAdmin,
  })

  const { data: fiscalSettings } = useQuery({ queryKey: ['fiscal-settings'], queryFn: getFiscalSettings })
  const globalTaxRate = fiscalSettings?.fiscal_tax_rate ?? 0
  const taxName = fiscalSettings?.fiscal_tax_name || 'IVA'

  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<PlanFormData>({
    resolver: zodResolver(planSchema) as unknown as Resolver<PlanFormData>,
  })

  const watchStatus = watch('status')
  const watchDownKbps = watch('speed_down_kbps')
  const watchUpKbps = watch('speed_up_kbps')
  const watchBurst = {
    burst_limit_down_kbps: watch('burst_limit_down_kbps'),
    burst_limit_up_kbps: watch('burst_limit_up_kbps'),
    burst_threshold_down_kbps: watch('burst_threshold_down_kbps'),
    burst_threshold_up_kbps: watch('burst_threshold_up_kbps'),
    burst_time_seconds: watch('burst_time_seconds'),
  }
  const watchFupEnabled = watch('fup_enabled')
  const watchFupReductionType = watch('fup_reduction_type')
  const watchFupReductionPercent = watch('fup_reduction_percent')

  // El impuesto efectivo es la tasa propia del plan o, si no tiene, la global.
  const watchTaxRate = watch('tax_rate') as unknown
  const formTaxRate = watchTaxRate === '' || watchTaxRate == null || Number.isNaN(Number(watchTaxRate))
    ? globalTaxRate : Number(watchTaxRate)
  const priceMode = watch('price_includes_tax') === false ? 'excluded' : 'included'
  const priceBreakdown = computePriceBreakdown(Number(watch('price')) || 0, formTaxRate, priceMode)

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: plans.length, active: 0, hidden: 0, discontinued: 0 }
    for (const p of plans) c[p.status ?? 'active'] += 1
    return c
  }, [plans])
  const visiblePlans = statusFilter === 'all' ? plans : plans.filter((p) => (p.status ?? 'active') === statusFilter)

  const tabErrors = (t: FormTab) => TAB_FIELDS[t].some((f) => Boolean((errors as FieldErrors<PlanFormData>)[f]))

  const { data: openChanges = [] } = useOpenChanges('plan', isAdmin)
  const cancelChange = useCancelChange('plan')

  const saveMutation = useMutation({
    mutationFn: async ({ data, options }: { data: PlanFormData; options?: ApplyOptions }) => {
      if (editingPlan) {
        await api.put(`/plans/${editingPlan.id}`, { ...data, ...options })
      } else {
        await api.post('/plans', data)
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plans'] })
      queryClient.invalidateQueries({ queryKey: ['installation-types'] })
      invalidateChanges(queryClient, 'plan')
      setDialogOpen(false)
      setApplyRequest(null)
      setEditingPlan(null)
      reset()
    },
    onError: (err, variables) => {
      const message = apiError(err, 'Error al guardar el plan')
      if (variables.options) setApplyError(message)
      else setErrorMessage(message)
    },
  })

  const submitPlan = (data: PlanFormData) => {
    if (editingPlan) {
      const changes = scheduledChanges('plan', editingPlan as unknown as Record<string, unknown>, data)
      const clients = (editingPlan.active_clients ?? 0) + (editingPlan.suspended_clients ?? 0)
      if (changes && clients > 0) {
        setApplyError(null)
        setApplyRequest({ data, changes })
        return
      }
    }
    saveMutation.mutate({ data })
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/plans/${id}`) },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plans'] })
      setConfirmDelete(null)
      setDeleteErrorMessage(null)
    },
    onError: (err) => setDeleteErrorMessage(apiError(err, 'No se puede eliminar este plan')),
  })

  const openDialog = (plan: Plan | null) => {
    setEditingPlan(plan)
    setErrorMessage(null)
    setTab('general')
    reset(plan ? planToForm(plan) : EMPTY_FORM)
    setDialogOpen(true)
  }

  // Al fallar la validación, saltar a la primera pestaña con errores.
  const onInvalid = (formErrors: FieldErrors<PlanFormData>) => {
    const first = (Object.keys(TAB_FIELDS) as FormTab[]).find((t) => TAB_FIELDS[t].some((f) => formErrors[f]))
    if (first) setTab(first)
  }

  const installationOptions = installationTypes.filter(
    (i) => i.active || i.id === editingPlan?.default_installation_type_id,
  )

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando planes...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
          <Zap className="w-6 h-6 text-cyan-400 animate-pulse" />
          Planes de Internet
        </h1>
        {isAdmin && (
          <button
            onClick={() => openDialog(null)}
            className="w-full sm:w-auto bg-primary hover:bg-primary-hover text-primary-foreground font-semibold px-4 py-2.5 rounded-lg flex items-center justify-center gap-2 transition-all shadow-lg shadow-primary/20 cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
            Agregar plan
          </button>
        )}
      </div>

      {plans.length > 0 && (
        <FilterChips
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'Todos', count: counts.all },
            { value: 'active', label: 'Activos', count: counts.active },
            { value: 'hidden', label: 'Ocultos', count: counts.hidden },
            { value: 'discontinued', label: 'Descontinuados', count: counts.discontinued },
          ]}
        />
      )}

      {plans.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Zap className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin planes registrados</h3>
          <p className="text-muted-foreground text-sm mb-6">
            Agrega tu primer plan de internet para comenzar a registrar clientes.
          </p>
          {isAdmin && (
            <button onClick={() => openDialog(null)} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primer plan
            </button>
          )}
        </div>
      ) : visiblePlans.length === 0 ? (
        <div className="glass-card p-8 text-center text-sm text-muted-foreground">No hay planes con este estado.</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visiblePlans.map((plan) => {
            const status = plan.status ?? 'active'
            const rate = effectiveTaxRate(plan, globalTaxRate)
            const planMode = plan.price_includes_tax === false ? 'excluded' : 'included'
            const b = computePriceBreakdown(plan.price, rate, planMode)
            return (
              <div
                key={plan.id}
                className={`glass-card relative overflow-hidden flex flex-col justify-between group hover:border-brand-500/30 hover:-translate-y-0.5 transition-all duration-300 ${status === 'discontinued' ? 'opacity-70' : ''}`}
              >
                <div className="h-[3px] w-full bg-gradient-to-r from-brand-500 to-brand-400/40" />

                <div className="p-5 flex-1 flex flex-col">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 shrink-0 bg-brand-900/30 rounded-lg flex items-center justify-center border border-brand-800/40">
                        {plan.highlight ? <Star className="w-4.5 h-4.5 text-amber-400" /> : <Zap className="w-4.5 h-4.5 text-brand-400" />}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-foreground truncate leading-tight">{plan.name}</h3>
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          <Badge tone={STATUS_TONES[status]} title={STATUS_HINTS[status]}>{PLAN_STATUS_LABELS[status]}</Badge>
                          <Badge tone="blue">{PLAN_CATEGORY_LABELS[plan.category ?? 'residential']}</Badge>
                          {plan.medium && <Badge tone="slate">{MEDIUM_LABELS[plan.medium]}</Badge>}
                          {hasAdvancedConfig(plan) && <Badge tone="brand" title="Ráfaga (burst) configurada">Ráfaga</Badge>}
                          {plan.fup_enabled && <Badge tone="amber" title="Reducción de ancho de banda por consumo">FUP</Badge>}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 pl-2">
                      <div className="text-xl font-bold text-brand-400 font-mono leading-none">${b.total.toFixed(2)}</div>
                      <div className="text-[10px] text-muted-foreground font-mono mt-1">
                        {planMode === 'excluded' ? `$${b.subtotal.toFixed(2)} + ${rate}% ${taxName}` : `${taxName} ${rate}% incluido`}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center rounded-lg border border-border/50 divide-x divide-border/50 mb-3 overflow-hidden">
                    <div className="flex-1 flex items-center gap-2 p-2.5">
                      <ArrowDown className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <div>
                        <p className="text-[10px] text-muted-foreground leading-none mb-1">Bajada</p>
                        <p className="text-sm font-semibold text-foreground font-mono leading-none">{plan.speed_down_mbps} Mbps</p>
                      </div>
                    </div>
                    <div className="flex-1 flex items-center gap-2 p-2.5">
                      <ArrowUp className="w-3.5 h-3.5 text-brand-400 shrink-0" />
                      <div>
                        <p className="text-[10px] text-muted-foreground leading-none mb-1">Subida</p>
                        <p className="text-sm font-semibold text-foreground font-mono leading-none">{plan.speed_up_mbps} Mbps</p>
                      </div>
                    </div>
                  </div>

                  {(plan.commitment_months || plan.default_installation_type_name) && (
                    <div className="space-y-1 mb-3 text-[11px] text-muted-foreground">
                      {plan.commitment_months && (
                        <p className="flex items-center gap-1.5"><CalendarClock className="w-3.5 h-3.5" />Permanencia de {plan.commitment_months} meses</p>
                      )}
                      {plan.default_installation_type_name && (
                        <p className="flex items-center gap-1.5"><Wrench className="w-3.5 h-3.5" />{plan.default_installation_type_name}</p>
                      )}
                    </div>
                  )}

                  <div className="flex gap-3 text-[13px] mb-3 px-0.5">
                    <span className="flex items-center gap-1 font-medium text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      {plan.active_clients ?? 0} Activos
                    </span>
                    <span className="flex items-center gap-1 font-medium text-amber-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                      {plan.suspended_clients ?? 0} Suspendidos
                    </span>
                  </div>

                  {openChanges.filter((c) => c.plan_id === plan.id).map((c) => (
                    <div key={c.id} className="mb-3">
                      <OpenChangeNote
                        change={c}
                        canCancel={isAdmin}
                        cancelling={cancelChange.isPending && cancelChange.variables === c.id}
                        onCancel={() => cancelChange.mutate(c.id)}
                      />
                    </div>
                  ))}

                  {formatFupSummary(plan) && (
                    <div className="flex items-center gap-2 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-2 text-[11px] text-amber-400">
                      <Gauge className="w-3.5 h-3.5 shrink-0" />
                      <span>{formatFupSummary(plan)}</span>
                    </div>
                  )}
                </div>

                {isAdmin && (
                  <div className="flex items-center justify-end gap-2 border-t border-border/50 px-5 py-3">
                    <button onClick={() => openDialog(plan)} className="btn-secondary py-1.5 px-3 text-xs" title="Editar plan">
                      <Edit2 className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    <button
                      onClick={() => { setConfirmDelete(plan.id); setDeleteErrorMessage(null) }}
                      className="btn-destructive py-1.5 px-3 text-xs"
                      title="Eliminar plan"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Eliminar
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {applyRequest && editingPlan && (
        <ApplyChangeDialog
          target="plan"
          targetId={editingPlan.id}
          targetName={editingPlan.name}
          oldValues={editingPlan as unknown as Record<string, unknown>}
          newValues={applyRequest.changes}
          pending={saveMutation.isPending}
          error={applyError}
          onCancel={() => setApplyRequest(null)}
          onConfirm={(options) => saveMutation.mutate({ data: applyRequest.data, options })}
        />
      )}

      {dialogOpen && (
        <Modal title={editingPlan ? `Editar: ${editingPlan.name}` : 'Agregar plan'} onClose={() => setDialogOpen(false)} size="xl">
          <form onSubmit={handleSubmit(submitPlan, onInvalid)} className="p-5 space-y-5">
            <ErrorBox message={errorMessage} />

            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'general', label: 'General', hasError: tabErrors('general') },
                { value: 'price', label: 'Precio y contrato', hasError: tabErrors('price') },
                { value: 'speed', label: 'Velocidad', hasError: tabErrors('speed') },
                { value: 'fup', label: 'Uso justo (FUP)', hasError: tabErrors('fup') },
              ]}
            />

            {/* Altura mínima común: el modal no salta al cambiar de pestaña. */}
            <div className="min-h-[400px]">
            {tab === 'general' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Field label="Nombre del plan *" error={errors.name?.message} className="md:col-span-2">
                  <input type="text" placeholder="Fibra Hogar 50 Mbps" {...register('name')} className="input-field" />
                </Field>
                <Field label="Descripción" error={errors.description?.message} className="md:col-span-2">
                  <textarea placeholder="Breve descripción del plan..." {...register('description')} rows={2} className="input-field resize-none py-2 text-sm" />
                </Field>
                <Field label="Estado" hint={STATUS_HINTS[(watchStatus ?? 'active') as PlanStatus]}>
                  <select {...register('status')} className="input-field text-sm cursor-pointer">
                    <option value="active">Activo</option>
                    <option value="hidden">Oculto (solo administradores)</option>
                    <option value="discontinued">Descontinuado</option>
                  </select>
                </Field>
                <Field label="Categoría">
                  <select {...register('category')} className="input-field text-sm cursor-pointer">
                    <option value="residential">Residencial</option>
                    <option value="business">Empresarial</option>
                    <option value="other">Otro</option>
                  </select>
                </Field>
                <Field label="Medio" hint="Al registrar un cliente se podrán filtrar los planes por el medio elegido.">
                  <select {...register('medium')} className="input-field text-sm cursor-pointer">
                    <option value="">Fibra y radio</option>
                    <option value="fiber">Solo fibra</option>
                    <option value="radio">Solo radio</option>
                  </select>
                </Field>
                <Field label="Orden en el catálogo" error={errors.sort_order?.message} hint="Menor número aparece primero.">
                  <input type="number" min={0} {...register('sort_order')} className="input-field font-mono text-sm" />
                </Field>
                <div className="md:col-span-2">
                  <Checkbox {...register('highlight')} label="Plan destacado" hint="Se marca con una estrella en el catálogo." />
                </div>
              </div>
            )}

            {tab === 'price' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Field label="Precio ($ USD) *" error={errors.price?.message}>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-mono">$</span>
                    <input type="number" step="0.01" placeholder="19.99" {...register('price')} className="input-field pl-7 font-mono text-sm" />
                  </div>
                  <Checkbox {...register('price_includes_tax')} label="El precio ya incluye el impuesto" />
                </Field>
                <Field label="Precio total mensual">
                  <div className="input-field font-mono text-sm flex items-center justify-between bg-secondary/40 cursor-default select-none">
                    <span className="text-foreground">${priceBreakdown.total.toFixed(2)}</span>
                    <span className="text-[10px] text-muted-foreground">{formTaxRate}% {taxName}</span>
                  </div>
                  <p className="text-[10px] text-muted-foreground mt-1">
                    Base ${priceBreakdown.subtotal.toFixed(2)} + {taxName} ${priceBreakdown.taxAmount.toFixed(2)}
                  </p>
                </Field>
                <Field
                  label={`Tasa de ${taxName} propia (%)`}
                  error={errors.tax_rate?.message}
                  hint={`Vacío: usa la tasa global (${globalTaxRate}%).`}
                >
                  <input type="number" step="0.01" placeholder={`Global: ${globalTaxRate}`} {...register('tax_rate')} className="input-field font-mono text-sm" />
                </Field>
                <Field label="Código de producto (SRI)" error={errors.sri_code?.message} hint="Opcional. Se usará en la facturación electrónica.">
                  <input type="text" placeholder="INT-050" {...register('sri_code')} className="input-field font-mono text-sm" />
                </Field>
                <Field
                  label="Permanencia mínima (meses)"
                  error={errors.commitment_months?.message}
                  hint="Vacío: sin permanencia. Se aplicará a los clientes que contraten este plan."
                >
                  <input type="number" min={1} max={60} placeholder="Sin permanencia" {...register('commitment_months')} className="input-field font-mono text-sm" />
                </Field>
                <Field label="Instalación sugerida" hint="Se propone al elegir este plan en el registro del cliente.">
                  <select {...register('default_installation_type_id')} className="input-field text-sm cursor-pointer">
                    <option value="">Ninguna</option>
                    {installationOptions.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name} · {i.mode === 'paid' ? `$${Number(i.price).toFixed(2)}` : 'Gratis con permanencia'}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Cargo por reconexión ($)"
                  error={errors.reconnection_fee?.message}
                  hint="Tras una suspensión por mora; va en la próxima factura. Vacío: el valor de Ajustes. 0: no cobra."
                >
                  <input type="number" step="0.01" min={0} placeholder="Valor de Ajustes" {...register('reconnection_fee')} className="input-field font-mono text-sm" />
                </Field>
              </div>
            )}

            {tab === 'speed' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Descarga (Kbps) *" error={errors.speed_down_kbps?.message} hint={formatKbps(watchDownKbps)}>
                    <input type="number" placeholder="50000" {...register('speed_down_kbps')} className="input-field font-mono text-sm" />
                  </Field>
                  <Field label="Subida (Kbps) *" error={errors.speed_up_kbps?.message} hint={formatKbps(watchUpKbps)}>
                    <input type="number" placeholder="25000" {...register('speed_up_kbps')} className="input-field font-mono text-sm" />
                  </Field>
                </div>
                <button type="button" onClick={() => setAdvancedModalOpen(true)} className="btn-secondary w-full justify-center text-xs py-2">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Ráfaga (burst)
                  {hasAdvancedConfig(watchBurst) && <span className="ml-1 w-1.5 h-1.5 rounded-full bg-brand-400" title="Ráfaga configurada" />}
                </button>
                {errors.burst_time_seconds?.message && <p className="text-xs text-destructive">{String(errors.burst_time_seconds.message)}</p>}
                {editingPlan && (
                  <p className="rounded-lg border border-brand-500/20 bg-brand-500/5 p-3 text-[11px] text-muted-foreground">
                    Al guardar un cambio de velocidad, ráfaga o nombre, se actualizan en MikroTik los clientes de este plan
                    (IP fija y PPPoE).
                  </p>
                )}
              </div>
            )}

            {tab === 'fup' && (
              <div className="space-y-3">
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-400">
                  La política se guarda, pero todavía no se aplica automáticamente: falta el motor de consumo por ciclo.
                </p>
                <div className="flex items-center gap-4">
                  <label className="relative inline-flex items-center cursor-pointer select-none flex-shrink-0">
                    <input type="checkbox" {...register('fup_enabled')} className="sr-only peer" />
                    <div className={toggleClass}></div>
                  </label>
                  <div>
                    <span className="text-sm font-medium text-foreground flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-brand-400" />
                      Reducir ancho de banda
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Al superar un consumo dentro del ciclo de facturación mensual, reduce el ancho de banda del cliente.
                    </span>
                  </div>
                </div>

                {watchFupEnabled && (
                  <div className="space-y-3 pl-1 pt-1">
                    <Field
                      label="Consumo que activa la reducción (GB)"
                      error={errors.fup_threshold_gb?.message as string | undefined}
                      hint="Se mide dentro del ciclo de facturación del cliente; el contador se reinicia en cada ciclo."
                    >
                      <input type="number" step="0.1" placeholder="200" {...register('fup_threshold_gb')} className="input-field font-mono text-sm" />
                    </Field>
                    <Field label="Tipo de reducción" error={errors.fup_reduction_type?.message as string | undefined}>
                      <select {...register('fup_reduction_type')} className="input-field text-sm">
                        <option value="">Selecciona...</option>
                        <option value="percentage">Porcentaje del plan</option>
                        <option value="fixed">Velocidad fija (Kbps)</option>
                      </select>
                    </Field>
                    {watchFupReductionType === 'percentage' && (
                      <Field label="Reducir al (%) del ancho de banda original" error={errors.fup_reduction_percent?.message as string | undefined}>
                        <div className="relative">
                          <input type="number" step="1" placeholder="50" {...register('fup_reduction_percent')} className="input-field pr-7 font-mono text-sm" />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-mono">%</span>
                        </div>
                        <p className="text-[10px] text-brand-400 mt-1 font-mono">
                          ↓ {formatKbps((Number(watchDownKbps) || 0) * (Number(watchFupReductionPercent) || 0) / 100)}
                          {'  '}/{'  '}
                          ↑ {formatKbps((Number(watchUpKbps) || 0) * (Number(watchFupReductionPercent) || 0) / 100)}
                        </p>
                      </Field>
                    )}
                    {watchFupReductionType === 'fixed' && (
                      <div className="grid grid-cols-2 gap-3">
                        <Field label="Descarga (Kbps)" error={errors.fup_reduction_down_kbps?.message as string | undefined}>
                          <input type="number" placeholder="Opcional" {...register('fup_reduction_down_kbps')} className="input-field font-mono text-sm" />
                        </Field>
                        <Field label="Subida (Kbps)">
                          <input type="number" placeholder="Opcional" {...register('fup_reduction_up_kbps')} className="input-field font-mono text-sm" />
                        </Field>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>

            <FormActions
              pending={saveMutation.isPending}
              submitLabel={editingPlan ? 'Guardar cambios' : 'Agregar plan'}
              onCancel={() => setDialogOpen(false)}
            />
          </form>
        </Modal>
      )}

      {dialogOpen && advancedModalOpen && createPortal(
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-10">
          <div className="glass-card w-full max-w-2xl mx-4 animate-fade-in my-auto">
            <div className="flex items-center justify-between p-5 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                <SlidersHorizontal className="w-4.5 h-4.5 text-brand-400" />
                Ráfaga (burst)
              </h2>
              <button type="button" onClick={() => setAdvancedModalOpen(false)} className="text-muted-foreground hover:text-foreground transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-6">
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-400">
                La ráfaga se aplica a los clientes con IP estática (colas simples) y a los PPPoE (perfil PPP).
                Con PCQ o sin control de velocidad en el router no se aplica.
              </p>
              <BurstEditor
                register={register}
                setValue={setValue}
                values={watchBurst}
                speedDownKbps={Number(watchDownKbps)}
                speedUpKbps={Number(watchUpKbps)}
              />
              {errors.burst_time_seconds?.message && (
                <p className="text-xs text-destructive">{String(errors.burst_time_seconds.message)}</p>
              )}
            </div>
            <div className="flex gap-3 border-t border-border/50 p-5">
              <button type="button" onClick={() => setAdvancedModalOpen(false)} className="btn-primary flex-1 justify-center">Listo</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {confirmDelete && (
        <ConfirmDelete
          title="¿Eliminar plan?"
          message="Esta acción no se puede deshacer. Solo se puede eliminar si no está asignado a clientes activos o suspendidos. Si ya no lo ofreces, márcalo como descontinuado."
          error={deleteErrorMessage}
          pending={deleteMutation.isPending}
          onCancel={() => { setConfirmDelete(null); setDeleteErrorMessage(null) }}
          onConfirm={() => deleteMutation.mutate(confirmDelete)}
        />
      )}
    </div>
  )
}
