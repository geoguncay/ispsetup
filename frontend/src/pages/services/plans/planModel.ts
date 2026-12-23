/**
 * Modelo del catálogo de planes: esquema del formulario, valores por defecto y utilidades.
 */
import { z } from 'zod'
import api from '@/services/api'
import { type Medium, type PlanCategory, type PlanStatus } from '@/lib/plans'
import { burstErrors } from './burst'
import { type BadgeTone } from '../shared'
export interface Plan {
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

export interface InstallationOption {
  id: string
  name: string
  mode: 'paid' | 'free_commitment'
  price: number
  active: boolean
}

export const optionalNumber = z.coerce.number().min(0).optional().nullable().or(z.literal('').transform(() => null))

// Vacío o 0 significa "sin dato": el backend exige >= 1 o nulo.
export const burstNumber = z.preprocess(
  (value) => (value === '' || value == null || Number(value) === 0 ? null : value),
  z.coerce.number().min(1).nullable(),
).optional()

/** Número opcional: vacío = null (no 0). */
export const nullableNumber = (min: number, max: number, message: string) => z.preprocess(
  (value) => (value === '' || value == null || Number.isNaN(Number(value)) ? null : Number(value)),
  z.number().min(min, message).max(max, message).nullable(),
)

export const emptyToNull = (value: unknown) => (value === '' || value == null ? null : value)

export const planSchema = z.object({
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

export type PlanFormData = z.infer<typeof planSchema>
export type FormTab = 'general' | 'price' | 'speed' | 'fup'

export const TAB_FIELDS: Record<FormTab, (keyof PlanFormData)[]> = {
  general: ['name', 'description', 'status', 'category', 'medium', 'sort_order', 'highlight'],
  price: ['price', 'price_includes_tax', 'tax_rate', 'commitment_months', 'default_installation_type_id', 'reconnection_fee', 'sri_code'],
  speed: ['speed_down_kbps', 'speed_up_kbps', 'burst_threshold_down_kbps', 'burst_threshold_up_kbps', 'burst_limit_down_kbps', 'burst_limit_up_kbps', 'burst_time_seconds'],
  fup: ['fup_enabled', 'fup_threshold_gb', 'fup_reduction_type', 'fup_reduction_percent', 'fup_reduction_down_kbps', 'fup_reduction_up_kbps'],
}

export const STATUS_TONES: Record<PlanStatus, BadgeTone> = { active: 'green', hidden: 'purple', discontinued: 'slate' }

export const STATUS_HINTS: Record<PlanStatus, string> = {
  active: 'Se ofrece al registrar clientes y al cambiar de plan.',
  hidden: 'Solo los administradores pueden asignarlo (planes corporativos o a medida).',
  discontinued: 'Ya no se ofrece a nuevos clientes; los que lo tienen lo conservan.',
}

export type StatusFilter = 'all' | PlanStatus

export async function fetchPlans(): Promise<Plan[]> {
  const { data } = await api.get('/plans')
  return data
}

export const toggleClass = "w-11 h-6 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"

export const EMPTY_FORM: PlanFormData = {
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

export function formatKbps(kbpsVal: unknown): string {
  const num = Number(kbpsVal)
  if (isNaN(num) || num <= 0) return '0 Mbps'
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)} Gbps`
  return `${(num / 1000).toFixed(2)} Mbps`
}

export function hasAdvancedConfig(values: Partial<Pick<Plan, 'burst_threshold_down_kbps' | 'burst_threshold_up_kbps' | 'burst_limit_down_kbps' | 'burst_limit_up_kbps' | 'burst_time_seconds'>> | null) {
  if (!values) return false
  const isPositive = (v: unknown) => { const n = Number(v); return !isNaN(n) && n > 0 }
  return Boolean(
    isPositive(values.burst_threshold_down_kbps) || isPositive(values.burst_threshold_up_kbps) ||
    isPositive(values.burst_limit_down_kbps) || isPositive(values.burst_limit_up_kbps) || isPositive(values.burst_time_seconds),
  )
}

export function formatFupSummary(plan: Plan): string | null {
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

export function planToForm(plan: Plan): PlanFormData {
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
