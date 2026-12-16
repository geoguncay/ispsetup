import { z } from 'zod'
import type { PlanStatus } from '@/lib/plans'
import { validateEcuadorianDocument } from '@/lib/validators'

export interface FormRouter {
  id: string
  name: string
  ip?: string
  latitude?: number | null
  longitude?: number | null
  site_id?: string | null
  site_name?: string | null
}

export interface FormPlan {
  id: string
  name: string
  price: number
  status?: PlanStatus | null
  speed_down_mbps?: number
  speed_up_mbps?: number
  description?: string
}

export interface FormCustomService {
  id: string
  name: string
  price: number
  description?: string
  recurring: boolean
  active: boolean
}

export interface InventoryItemOption {
  id: string
  name: string
  code: string
  model: string | null
  category: string | null
  quantity: number
}

export interface SelectedInventoryItem {
  /** '' mientras el equipo sugerido del kit aún no tiene un artículo elegido (no se guarda). */
  inventory_item_id: string
  item_name: string
  item_code: string
  /** Nombre del puesto del kit al que responde (Antena, ONU, Router...). */
  slot: string
  quantity: number
  serial_number: string
  mac: string
  ip_address: string
  uses_client_ip: boolean
  /** Sondear el equipo por SNMP (señal, CCQ, tasas). Requiere SNMP activo en el equipo. */
  snmp_enabled: boolean
  notes: string
}

// Centrado por defecto en Quito, Ecuador
export const DEFAULT_CENTER: [number, number] = [-0.180653, -78.467834]

export interface InvoicePeriodPreview {
  period: string
  amount: number
  due_date: string
  is_prorated: boolean
  can_generate: boolean
  invoice_status: string | null
}

export interface NextInvoicePreview {
  plan_name: string
  current: InvoicePeriodPreview
  next: InvoicePeriodPreview
}

export function formatIsoDate(iso: string): string {
  const d = new Date(iso)
  const day = String(d.getDate()).padStart(2, '0')
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const year = d.getFullYear()
  return `${day}/${month}/${year}`
}

export function invoiceStatusLabel(status: string): string {
  switch (status) {
    case 'pending': return 'Pendiente de pago'
    case 'partial': return 'Abonada'
    case 'overdue': return 'Vencida'
    case 'paid': return 'Pagada'
    default: return status
  }
}

export const DEFAULT_CUTOFF_DATES = [1, 5, 10, 15, 28]

export const clientSchema = z.object({
  id: z.string().optional(),
  last_name: z.string().min(2, 'Mínimo 2 caracteres').max(60),
  first_name: z.string().min(2, 'Mínimo 2 caracteres').max(60),
  full_name: z.string().optional(),
  document_type: z.enum(['cedula', 'ruc']),
  cedula: z.string(),
  phone: z.string().max(40).optional().or(z.literal('')),
  address: z.string().min(5, 'Mínimo 5 caracteres').max(255),
  latitude: z.coerce.number().optional().nullable(),
  longitude: z.coerce.number().optional().nullable(),
  router_id: z.string().min(1, 'Debe seleccionar un router'),
  access_point_id: z.string().optional().nullable(),
  // '' = cliente nuevo sin elegir (bloquea guardar); 'unspecified' = cliente antiguo (solo avisa)
  medium: z.enum(['radio', 'fiber', 'unspecified']).or(z.literal('')),
  access_method: z.enum(['static', 'pppoe']),
  plan_id: z.string().optional().nullable(),
  custom_service_ids: z.array(z.string()).optional(),
  active: z.boolean().optional(),
  ip: z.string().optional().nullable(),
  mac: z.string().optional().nullable(),
  notes_ip: z.string().optional().nullable(),
  ppp_username: z.string().optional().nullable(),
  ppp_password: z.string().optional().nullable(),
  profile_id: z.string().optional().nullable(),
  email: z.string().min(1, 'El correo electrónico es obligatorio').email('Ingrese un correo válido'),
  created_at: z.string().optional().nullable(),
  billing_start: z.string().optional().nullable(),
  billing_period_start_day: z.coerce.number().min(1).max(31).optional().nullable(),
  invoice_advance_days: z.coerce.number().min(0).optional().nullable(),
  billing_type: z.string().optional().nullable(),
  auto_apply_payment: z.boolean().optional(),
  auto_approve_send: z.boolean().optional(),
  stop_billing_when_suspended: z.boolean().optional(),
  use_auto_credit: z.boolean().optional(),
  separate_proration: z.boolean().optional(),
  // Selector de la fecha de corte (no se envía): 'registro' o el día del mes. Fija billing_period_start_day.
  dia_pago: z.string().optional().nullable(),
}).superRefine((data, ctx) => {
  // 1. Validar identificación (cédula o ruc)
  const connection_type = data.document_type
  const doc = data.cedula

  if (!doc) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'La identificación es obligatoria',
      path: ['cedula'],
    })
  } else if (!/^\d+$/.test(doc)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Solo números',
      path: ['cedula'],
    })
  } else if (connection_type === 'cedula') {
    if (doc.length !== 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La cédula ecuatoriana debe tener exactamente 10 dígitos',
        path: ['cedula'],
      })
    } else if (!validateEcuadorianDocument(doc, 'cedula')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La cédula ingresada no es válida',
        path: ['cedula'],
      })
    }
  } else if (connection_type === 'ruc') {
    if (doc.length !== 13) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'El RUC debe tener exactamente 13 dígitos',
        path: ['cedula'],
      })
    } else if (!validateEcuadorianDocument(doc, 'ruc')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'El RUC ingresado no es válido',
        path: ['cedula'],
      })
    }
  }

  // 1b. Medio de conexión obligatorio (clientes nuevos arrancan en ''); los antiguos
  // pueden llegar como 'unspecified' — la UI muestra un aviso pero no bloquea.
  if (!data.medium) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Seleccione el medio de conexión',
      path: ['medium'],
    })
  }

  // 2. Validar IP obligatoria para el método estático, o credenciales para PPPoE
  if (data.access_method === 'static' && (!data.ip || data.ip.trim() === '')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'La dirección IP es obligatoria',
      path: ['ip'],
    })
  } else if (data.access_method === 'pppoe') {
    if (!data.ppp_username || data.ppp_username.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'El usuario PPPoE es obligatorio',
        path: ['ppp_username'],
      })
    }
    if (!data.ppp_password || data.ppp_password.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La contraseña PPPoE es obligatoria',
        path: ['ppp_password'],
      })
    }
    if (!data.plan_id || data.plan_id.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Debe seleccionar un plan para la conexión PPPoE',
        path: ['plan_id'],
      })
    }
  }
})

export type ClientFormData = z.infer<typeof clientSchema>

export interface FormClient {
  id: string
  full_name: string
  last_name?: string | null
  first_name?: string | null
  cedula: string
  phone: string
  address: string
  email?: string | null
  active: boolean
  access_method: 'static' | 'pppoe'
  medium?: 'radio' | 'fiber' | 'unspecified'
  router_id: string
  access_point_id?: string | null
  access_point_name?: string | null
  latitude?: number | null
  longitude?: number | null
  created_at?: string | null
  billing_start?: string | null
  billing_period_start_day?: number | null
  invoice_advance_days?: number | null
  billing_type?: string | null
  auto_apply_payment?: boolean | null
  auto_approve_send?: boolean | null
  stop_billing_when_suspended?: boolean | null
  use_auto_credit?: boolean | null
  separate_proration?: boolean | null
  plan_activo?: { id: string; name: string; price: number } | null
  static_ip?: {
    ip: string
    mac?: string | null
    notes?: string | null
  } | null
  pppoe_secret?: {
    ppp_username: string
    ppp_password: string
    profile_id: string
  } | null
  custom_services?: { id: string; name: string; price: number; recurring: boolean }[] | null
}


export type StepId = 1 | 2 | 3 | 4 | 5

/** Campos del formulario que valida cada paso (para marcar la pestaña con error y saltar a ella). */
export const STEP_FIELDS: Record<StepId, string[]> = {
  1: ['last_name', 'first_name', 'document_type', 'cedula', 'phone', 'address', 'email', 'created_at', 'latitude', 'longitude'],
  2: ['medium', 'router_id', 'access_point_id', 'access_method', 'ip', 'mac', 'notes_ip', 'ppp_username', 'ppp_password', 'profile_id'],
  3: [],
  4: ['plan_id', 'dia_pago', 'custom_service_ids'],
  5: ['billing_start', 'billing_period_start_day', 'invoice_advance_days', 'billing_type'],
}
