/**
 * Cambios de precio y velocidad de planes y servicios con modo de aplicación (Fase 2 de
 * docs/PLAN_INSTALACION_SERVICIOS.md): tipos, detección de cambios y consultas a la API.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'

export type ApplyMode = 'immediate' | 'next_cycle' | 'scheduled' | 'new_clients_only'
export type TargetType = 'plan' | 'service'

export interface ApplyOptions {
  apply_mode: ApplyMode
  effective_at?: string | null
  price_locked_until?: string | null
}

export interface ChangePreview {
  affected: number
  with_agreed_price: number
  price_changed: boolean
  speed_changed: boolean
  current_price: number
  new_price: number
  monthly_before: number
  monthly_after: number
  default_lock_until: string
  pending_scheduled: boolean
}

export interface PlanChange {
  id: string
  target_type: TargetType
  plan_id: string | null
  custom_service_id: string | null
  target_name: string | null
  old_values: Record<string, number | boolean | string | null>
  new_values: Record<string, number | boolean | string | null>
  apply_mode: ApplyMode
  effective_at: string | null
  price_locked_until: string | null
  status: 'scheduled' | 'applying' | 'applied' | 'failed' | 'cancelled'
  affected_count: number
  locked_count: number
  synced_count: number
  errors: string[]
  created_by_name: string | null
  created_at: string
  applied_at: string | null
}

/** Campos cuyo cambio pregunta cuándo aplicarse (el resto se aplica en el acto). */
export const SCHEDULED_FIELDS = {
  plan: ['price', 'price_includes_tax', 'speed_down_kbps', 'speed_up_kbps'],
  service: ['price', 'price_includes_tax'],
} as const satisfies Record<TargetType, readonly string[]>

type Values = Record<string, unknown>

const norm = (v: unknown) => (typeof v === 'boolean' || v == null ? v ?? null : Number(v))

/** Los campos de precio o velocidad que cambian entre el registro guardado y el formulario. */
export function scheduledChanges(target: TargetType, saved: Values, form: Values): Values | null {
  const out: Values = {}
  for (const key of SCHEDULED_FIELDS[target]) {
    const before = key === 'price_includes_tax' ? saved[key] !== false : norm(saved[key])
    const after = key === 'price_includes_tax' ? form[key] !== false : norm(form[key])
    if (before !== after) out[key] = after
  }
  return Object.keys(out).length ? out : null
}

const changesKey = (target: TargetType) => ['plan-changes', target, 'open']

/** Cambios programados o en curso; mientras alguno se aplica, se consulta cada 3 s. */
export function useOpenChanges(target: TargetType, enabled = true) {
  return useQuery<PlanChange[]>({
    queryKey: changesKey(target),
    queryFn: async () => (await api.get('/plan-changes', { params: { target_type: target, open_only: true } })).data,
    enabled,
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'applying') ? 3000 : false),
  })
}

export function useCancelChange(target: TargetType) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => (await api.post(`/plan-changes/${id}/cancel`)).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['plan-changes', target] }),
  })
}

export function invalidateChanges(queryClient: ReturnType<typeof useQueryClient>, target: TargetType) {
  queryClient.invalidateQueries({ queryKey: ['plan-changes', target] })
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

/** Primer día del mes siguiente (fecha propuesta para un cambio programado), en formato AAAA-MM-DD. */
export function firstOfNextMonth(today = new Date()): string {
  const d = new Date(today.getFullYear(), today.getMonth() + 1, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

export function tomorrow(today = new Date()): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** "Precio $20.00 → $25.00 · Bajada 50 → 60 Mbps" */
export function describeValues(oldValues: Values, newValues: Values): string[] {
  const parts: string[] = []
  const money = (v: unknown) => `$${Number(v ?? 0).toFixed(2)}`
  const mbps = (v: unknown) => `${Math.round(Number(v ?? 0) / 1000)} Mbps`
  if ('price' in newValues) parts.push(`Precio ${money(oldValues.price)} → ${money(newValues.price)}`)
  if ('price_includes_tax' in newValues) {
    parts.push(newValues.price_includes_tax ? 'Precio con impuesto incluido' : 'Precio sin impuesto')
  }
  if ('speed_down_kbps' in newValues) parts.push(`Bajada ${mbps(oldValues.speed_down_kbps)} → ${mbps(newValues.speed_down_kbps)}`)
  if ('speed_up_kbps' in newValues) parts.push(`Subida ${mbps(oldValues.speed_up_kbps)} → ${mbps(newValues.speed_up_kbps)}`)
  return parts
}
