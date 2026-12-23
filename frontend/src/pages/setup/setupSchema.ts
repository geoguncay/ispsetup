/**
 * Esquema de validación y pasos del asistente de configuración inicial.
 */
import { z } from 'zod'
import { UserCheck, Building2, Receipt } from 'lucide-react'
export const setupSchema = z
  .object({
    // Paso 1 — Administrador
    name: z.string().trim().min(2, 'Mínimo 2 caracteres').max(120, 'Máximo 120 caracteres'),
    email: z.string().trim().email('Email inválido'),
    password: z.string().min(8, 'Mínimo 8 caracteres').max(128, 'Máximo 128 caracteres'),
    confirm: z.string(),

    // Paso 2 — Empresa y localización
    company_name: z.string().trim().max(120, 'Máximo 120 caracteres'),
    company_ruc: z.string().trim().max(20, 'Máximo 20 caracteres'),
    company_phone: z.string().trim().max(40, 'Máximo 40 caracteres'),
    company_address: z.string().trim().max(255, 'Máximo 255 caracteres'),
    company_email: z
      .string()
      .trim()
      .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Email inválido'),
    loc_timezone: z.string().min(1, 'Selecciona una zona horaria').max(60),
    loc_currency_code: z.string().trim().min(1, 'Requerido').max(10),
    loc_currency_symbol: z.string().trim().min(1, 'Requerido').max(5),
    loc_date_format: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']),
    loc_time_format: z.enum(['24H', '12H']),

    // Paso 3 — Facturación y suspensión
    fiscal_tax_name: z.string().trim().min(1, 'Requerido').max(20),
    fiscal_tax_rate: z
      .number({ error: 'Ingresa un porcentaje válido' })
      .min(0, 'Entre 0 y 100')
      .max(100, 'Entre 0 y 100'),
    fiscal_invoice_prefix: z.string().trim().min(1, 'Requerido').max(20),
    billing_generation_mode: z.enum(['fixed_day', 'cutoff_date', 'billing_start']),
    billing_default_payment_day: z
      .number({ error: 'Ingresa un día válido' })
      .int('Debe ser entero')
      .min(1, 'Entre 1 y 28')
      .max(28, 'Entre 1 y 28'),
    billing_default_grace_days: z
      .number({ error: 'Ingresa un número válido' })
      .int('Debe ser entero')
      .min(0, 'Entre 0 y 90')
      .max(90, 'Entre 0 y 90'),
    suspension_automatic: z.boolean(),
  })
  .refine((d) => d.password === d.confirm, {
    path: ['confirm'],
    message: 'Las contraseñas no coinciden',
  })

export type SetupForm = z.infer<typeof setupSchema>

export const STEPS = [
  {
    id: 0,
    title: 'Cuenta de administrador',
    shortTitle: 'Admin',
    subtitle: 'Credenciales de acceso principal',
    icon: UserCheck,
  },
  {
    id: 1,
    title: 'Tu ISP y localización',
    shortTitle: 'Empresa',
    subtitle: 'Identidad, zona horaria y moneda',
    icon: Building2,
  },
  {
    id: 2,
    title: 'Facturación inicial',
    shortTitle: 'Facturación',
    subtitle: 'Impuesto, ciclo y suspensión',
    icon: Receipt,
  },
] as const

export const STEP_FIELDS: Record<number, (keyof SetupForm)[]> = {
  0: ['name', 'email', 'password', 'confirm'],
  1: [
    'company_name',
    'company_ruc',
    'company_phone',
    'company_address',
    'company_email',
    'loc_timezone',
    'loc_currency_code',
    'loc_currency_symbol',
    'loc_date_format',
    'loc_time_format',
  ],
  2: [
    'fiscal_tax_name',
    'fiscal_tax_rate',
    'fiscal_invoice_prefix',
    'billing_generation_mode',
    'billing_default_payment_day',
    'billing_default_grace_days',
    'suspension_automatic',
  ],
}
