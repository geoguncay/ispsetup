/**
 * Promoción e instalación del alta (solo clientes nuevos) y la vista previa de facturación calculada en el
 * servidor con la facturación real (POST /clients/preview-billing).
 */
import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import api from '@/services/api'

export type ChargeMode = 'first_invoice' | 'separate_invoice'

export interface InstallationDraft {
  installation_type_id: string
  charge_mode: ChargeMode
  /** Monto cobrado en los términos del catálogo; vacío = precio de lista. */
  charged_amount: string
  price_change_reason: string
}

export interface InstallationTypeOption {
  id: string
  name: string
  mode: 'paid' | 'free_commitment'
  price: number
  price_includes_tax: boolean
  commitment_months: number | null
  medium: 'fiber' | 'radio' | null
  active: boolean
}

export interface PromotionOption {
  id: string
  name: string
  discount_type: 'percent' | 'fixed_amount' | 'fixed_price' | 'free_months'
  value: number | null
  duration_months: number | null
  applies_to: string
  eligibility: 'new_clients' | 'existing_clients' | 'all'
  commitment_months: number | null
  available: boolean
  plan_ids: string[]
}

export interface PreviewLine {
  description: string
  kind: string
  unit_price: number
  amount: number
  discount_amount: number
  discount_label: string | null
}

export interface PreviewInvoice {
  period: string
  amount: number
  is_prorated: boolean
  items: PreviewLine[]
}

export interface BillingPreview {
  plan_name: string
  monthly_regular: number
  monthly_with_discounts: number
  discount: { name: string; discount_type: string; value: number | null; applies_to: string; cycles_total: number | null; commitment_months: number | null } | null
  installation: { name: string; mode: string; list_price: number; charged_amount: number; charge_mode: ChargeMode; commitment_months: number | null } | null
  commitment_end: string | null
  commitment_months: number | null
  first_invoice: PreviewInvoice
  separate_invoice: PreviewInvoice | null
  next_invoice: PreviewInvoice
}

export function describePromotion(p: Pick<PromotionOption, 'discount_type' | 'value' | 'duration_months'>): string {
  const what = p.discount_type === 'percent' ? `${p.value ?? 0} %`
    : p.discount_type === 'fixed_amount' ? `−$${Number(p.value ?? 0).toFixed(2)}`
      : p.discount_type === 'fixed_price' ? `precio $${Number(p.value ?? 0).toFixed(2)}`
        : 'gratis'
  return p.duration_months ? `${what} por ${p.duration_months} ${p.duration_months === 1 ? 'mes' : 'meses'}` : what
}

interface Args {
  open: boolean
  isEdit: boolean
  formVersion: number
  planId: string | null | undefined
  serviceIds: string[]
  billingStart: string | null | undefined
  billingPeriodStartDay: number | string | null | undefined
  routerId: string | null | undefined
  medium: string | null | undefined
}

const EMPTY = { promotionId: '', installation: null as InstallationDraft | null }

export function useSignupTerms({ open, isEdit, formVersion, planId, serviceIds, billingStart, billingPeriodStartDay, routerId, medium }: Args) {
  // Se reinicia con cada apertura del formulario (o "registrar otro") sin un efecto: el estado lleva su clave.
  const key = `${open}-${formVersion}`
  const [state, setState] = useState({ key, ...EMPTY })
  const current = state.key === key ? state : { key, ...EMPTY }
  const setPromotionId = (promotionId: string) => setState({ ...current, promotionId })
  const setInstallation = (installation: InstallationDraft | null) => setState({ ...current, installation })

  const enabled = open && !isEdit
  const { data: allPromotions = [] } = useQuery<PromotionOption[]>({
    queryKey: ['promotions'],
    queryFn: async () => (await api.get('/promotions')).data,
    enabled,
    staleTime: 60_000,
  })
  const { data: allInstallationTypes = [] } = useQuery<InstallationTypeOption[]>({
    queryKey: ['installation-types'],
    queryFn: async () => (await api.get('/installation-types')).data,
    enabled,
    staleTime: 60_000,
  })

  const promotions = allPromotions.filter((p) =>
    p.available && p.eligibility !== 'existing_clients'
    && (!p.plan_ids.length || !['plan', 'all'].includes(p.applies_to) || (!!planId && p.plan_ids.includes(planId))))
  const installationTypes = allInstallationTypes.filter((t) =>
    t.active && (!t.medium || !medium || medium === 'unspecified' || t.medium === medium))

  // Una promoción que ya no aplica al plan elegido se descarta.
  const promotionId = promotions.some((p) => p.id === current.promotionId) ? current.promotionId : ''
  const installation = current.installation
  const installationType = installation ? allInstallationTypes.find((t) => t.id === installation.installation_type_id) ?? null : null

  const installationPayload = installation && installationType ? {
    installation_type_id: installation.installation_type_id,
    charge_mode: installationType.mode === 'free_commitment' ? 'first_invoice' : installation.charge_mode,
    charged_amount: installationType.mode === 'paid' && installation.charged_amount !== '' ? Number(installation.charged_amount) : null,
    price_change_reason: installation.price_change_reason.trim() || null,
  } : null

  const amountChanged = !!installationType && installationType.mode === 'paid' && installation?.charged_amount !== ''
    && Math.abs(Number(installation?.charged_amount) - Number(installationType.price)) >= 0.005
  const missingReason = amountChanged && (installation?.price_change_reason.trim().length ?? 0) < 3

  const body = planId ? {
    plan_id: planId,
    promotion_id: promotionId || null,
    installation: missingReason ? null : installationPayload,
    custom_service_ids: serviceIds,
    billing_start: billingStart ? `${billingStart}T12:00:00` : null,
    billing_period_start_day: billingPeriodStartDay ? Number(billingPeriodStartDay) : null,
    router_id: routerId || null,
  } : null

  const preview = useQuery<BillingPreview>({
    queryKey: ['client-billing-preview', body],
    queryFn: async () => (await api.post('/clients/preview-billing', body)).data,
    enabled: enabled && !!body,
    placeholderData: keepPreviousData,
    retry: false,
  })

  return {
    promotions,
    installationTypes,
    promotionId,
    setPromotionId,
    installation,
    installationType,
    setInstallation,
    amountChanged,
    missingReason,
    preview,
    /** Campos que se agregan al crear el cliente. */
    payload: () => ({ promotion_id: promotionId || null, installation: installationPayload }),
  }
}

export type SignupTerms = ReturnType<typeof useSignupTerms>
