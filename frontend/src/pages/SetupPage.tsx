/**
 * SetupPage — Asistente de configuración inicial (3 pasos) del primer arranque.
 * Solo accesible mientras el sistema no tenga usuarios.
 *
 * Paso 1: Cuenta de administrador (obligatorio)
 * Paso 2: Datos del ISP y localización (con preset por país y zona horaria detectada)
 * Paso 3: Facturación básica y suspensión automática (opcional)
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  Wifi,
  Eye,
  EyeOff,
  Loader2,
  UserCheck,
  Building2,
  Receipt,
  Check,
  ArrowRight,
  ArrowLeft,
  Globe,
  Info,
  ShieldAlert,
  Sparkles,
} from 'lucide-react'
import axios from 'axios'
import { useAuthStore } from '@/stores/authStore'
import {
  TIMEZONE_OPTIONS,
  detectBrowserTimezone,
  formatTimezoneOption,
} from '@/lib/timezones'
import {
  COUNTRY_PRESETS,
  detectPresetByTimezone,
  findPresetByCode,
} from '@/lib/setupPresets'

const setupSchema = z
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

type SetupForm = z.infer<typeof setupSchema>

const STEPS = [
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

const STEP_FIELDS: Record<number, (keyof SetupForm)[]> = {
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

function getPasswordStrength(password: string): { level: number; label: string; color: string } {
  if (!password) return { level: 0, label: '', color: '' }
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1
  if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1
  if (score <= 1) return { level: 1, label: 'Débil', color: 'bg-red-500' }
  if (score === 2) return { level: 2, label: 'Aceptable', color: 'bg-amber-500' }
  if (score === 3) return { level: 3, label: 'Buena', color: 'bg-sky-500' }
  return { level: 4, label: 'Fuerte', color: 'bg-emerald-500' }
}

function describeBillingSummary(
  mode: SetupForm['billing_generation_mode'],
  day: number,
  graceDays: number,
  taxName: string,
  taxRate: number,
): string {
  const safeDay = Number.isFinite(day) ? day : 5
  const safeGrace = Number.isFinite(graceDays) ? graceDays : 10
  const safeRate = Number.isFinite(taxRate) ? taxRate : 0

  const when =
    mode === 'fixed_day'
      ? `el día ${safeDay} de cada mes`
      : mode === 'cutoff_date'
        ? 'el día de corte de cada cliente'
        : 'el día en que cada cliente inició su facturación'

  const due =
    safeGrace === 0
      ? 'el mismo día de emisión'
      : `${safeGrace} día${safeGrace === 1 ? '' : 's'} después`

  const taxText =
    safeRate > 0 ? ` con ${taxName || 'impuesto'} del ${safeRate}%` : ' sin impuesto global (0%)'

  return `Las facturas se emitirán ${when}, vencerán ${due}${taxText}.`
}

export function SetupPage() {
  const navigate = useNavigate()
  const { completeFirstRun } = useAuthStore()

  const detectedTz = useMemo(() => detectBrowserTimezone(), [])
  const initialPreset = useMemo(() => detectPresetByTimezone(detectedTz), [detectedTz])

  const [step, setStep] = useState(0)
  const [countryCode, setCountryCode] = useState<string>(initialPreset?.code ?? 'OTHER')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const {
    register,
    control,
    handleSubmit,
    trigger,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<SetupForm>({
    resolver: zodResolver(setupSchema),
    mode: 'onTouched',
    defaultValues: {
      name: '',
      email: '',
      password: '',
      confirm: '',
      company_name: '',
      company_ruc: '',
      company_phone: '',
      company_address: '',
      company_email: '',
      loc_timezone: initialPreset?.timezone ?? detectedTz,
      loc_currency_code: initialPreset?.currencyCode ?? 'USD',
      loc_currency_symbol: initialPreset?.currencySymbol ?? '$',
      loc_date_format: initialPreset?.dateFormat ?? 'DD/MM/YYYY',
      loc_time_format: initialPreset?.timeFormat ?? '24H',
      fiscal_tax_name: initialPreset?.taxName ?? 'IVA',
      fiscal_tax_rate: initialPreset?.taxRate ?? 0,
      fiscal_invoice_prefix: 'FAC-',
      billing_generation_mode: 'fixed_day',
      billing_default_payment_day: 5,
      billing_default_grace_days: 10,
      suspension_automatic: false,
    },
  })

  const [
    passwordValue,
    companyNameValue,
    currentTimezone,
    generationMode,
    paymentDay,
    graceDays,
    taxName,
    taxRate,
    suspensionAuto,
  ] = useWatch({
    control,
    name: [
      'password',
      'company_name',
      'loc_timezone',
      'billing_generation_mode',
      'billing_default_payment_day',
      'billing_default_grace_days',
      'fiscal_tax_name',
      'fiscal_tax_rate',
      'suspension_automatic',
    ],
  })

  const activePreset = findPresetByCode(countryCode)
  const taxIdLabel = activePreset?.taxIdLabel ?? 'RUC / ID fiscal'
  const strength = getPasswordStrength(passwordValue)

  const timezoneOptions = useMemo(() => {
    const hasCurrent = TIMEZONE_OPTIONS.some((tz) => tz.value === currentTimezone)
    const hasDetected = TIMEZONE_OPTIONS.some((tz) => tz.value === detectedTz)
    const extras = []
    if (currentTimezone && !hasCurrent) {
      extras.push(formatTimezoneOption(currentTimezone))
    }
    if (detectedTz && detectedTz !== currentTimezone && !hasDetected) {
      extras.push(formatTimezoneOption(detectedTz))
    }
    return [...extras, ...TIMEZONE_OPTIONS]
  }, [currentTimezone, detectedTz])

  const handleCountryChange = (code: string) => {
    setCountryCode(code)
    const preset = findPresetByCode(code)
    if (!preset) return
    setValue('loc_timezone', preset.timezone, { shouldValidate: true })
    setValue('loc_currency_code', preset.currencyCode, { shouldValidate: true })
    setValue('loc_currency_symbol', preset.currencySymbol, { shouldValidate: true })
    setValue('loc_date_format', preset.dateFormat, { shouldValidate: true })
    setValue('loc_time_format', preset.timeFormat, { shouldValidate: true })
    setValue('fiscal_tax_name', preset.taxName, { shouldValidate: true })
    setValue('fiscal_tax_rate', preset.taxRate, { shouldValidate: true })
  }

  const handleNext = async () => {
    setError(null)
    const valid = await trigger(STEP_FIELDS[step])
    if (!valid) return
    // Verificación extra para coincidencia de contraseñas en el paso 1
    if (step === 0) {
      const { password, confirm } = getValues()
      if (password !== confirm) {
        await trigger('confirm')
        return
      }
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1))
  }

  const submitSetup = async (data: SetupForm, includeBilling: boolean) => {
    setError(null)
    setSubmitting(true)
    try {
      const payload: Record<string, unknown> = {
        name: data.name,
        email: data.email,
        password: data.password,
        company_name: data.company_name || undefined,
        company_ruc: data.company_ruc || undefined,
        company_phone: data.company_phone || undefined,
        company_address: data.company_address || undefined,
        company_email: data.company_email || undefined,
        loc_timezone: data.loc_timezone,
        loc_locale: 'es',
        loc_currency_code: data.loc_currency_code.toUpperCase(),
        loc_currency_symbol: data.loc_currency_symbol,
        loc_date_format: data.loc_date_format,
        loc_time_format: data.loc_time_format,
      }

      if (includeBilling) {
        payload.fiscal_tax_name = data.fiscal_tax_name
        payload.fiscal_tax_rate = data.fiscal_tax_rate
        payload.fiscal_invoice_prefix = data.fiscal_invoice_prefix
        payload.billing_generation_mode = data.billing_generation_mode
        if (data.billing_generation_mode === 'fixed_day') {
          payload.billing_default_payment_day = data.billing_default_payment_day
        }
        payload.billing_default_grace_days = data.billing_default_grace_days
        payload.suspension_automatic = data.suspension_automatic
      }

      const { data: tokens } = await axios.post('/api/auth/first-run', payload)
      await completeFirstRun(tokens.access_token, tokens.refresh_token)
      navigate('/dashboard', { replace: true })
    } catch (err: unknown) {
      const e = err as { response?: { status?: number; data?: { detail?: unknown } } }
      if (e?.response?.status === 409) {
        navigate('/login', { replace: true })
        return
      }
      const detail = e?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'No se pudo completar la configuración inicial')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSkipBilling = async () => {
    setError(null)
    const okStep1 = await trigger(STEP_FIELDS[0])
    const okStep2 = await trigger(STEP_FIELDS[1])
    if (!okStep1) {
      setStep(0)
      return
    }
    if (!okStep2) {
      setStep(1)
      return
    }
    await submitSetup(getValues(), false)
  }

  const onFormSubmit = async (e: React.FormEvent) => {
    if (step < STEPS.length - 1) {
      e.preventDefault()
      await handleNext()
      return
    }
    await handleSubmit((data) => submitSetup(data, true))(e)
  }

  const previewBrand = companyNameValue?.trim() || 'ISP SETUP'

  return (
    <div className="min-h-screen flex bg-surface-200">
      {/* ── Panel izquierdo — branding + progreso (desktop) ── */}
      <aside className="hidden lg:flex flex-col justify-between lg:w-[42%] xl:w-[44%] flex-shrink-0 p-12 relative overflow-hidden border-r border-border">
        <div className="absolute inset-0 bg-gradient-to-br from-brand-900/80 via-surface-50 to-surface-200 pointer-events-none" />
        <div className="absolute top-0 left-0 w-96 h-96 bg-brand-600/20 rounded-full blur-3xl -translate-x-1/2 -translate-y-1/2 pointer-events-none" />
        <div className="absolute bottom-0 right-0 w-64 h-64 bg-brand-500/10 rounded-full blur-3xl translate-x-1/4 translate-y-1/4 pointer-events-none" />

        {/* Logo */}
        <div className="flex items-center gap-3 relative z-10">
          <div className="w-10 h-10 bg-brand-600 rounded-xl flex items-center justify-center shadow-lg shadow-brand-600/30">
            <Wifi className="w-5 h-5 text-white" strokeWidth={2.5} />
          </div>
          <div>
            <p className="font-bold text-foreground">{previewBrand}</p>
            <p className="text-xs text-muted-foreground">
              ISP<span className="font-bold text-red-500">SETUP</span>
            </p>
          </div>
        </div>

        {/* Título + Stepper vertical */}
        <div className="relative z-10 space-y-8 my-auto py-8">
          <div>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-400 bg-brand-500/10 border border-brand-500/20 rounded-full px-3 py-1 mb-4">
              <Sparkles className="w-3.5 h-3.5" />
              Primer arranque
            </span>
            <h1 className="text-3xl xl:text-4xl font-bold text-foreground leading-tight">
              Configura tu red<br />
              <span className="text-brand-400">en menos de 2 minutos</span>
            </h1>
            <p className="mt-3 text-muted-foreground text-sm max-w-sm">
              Define tu cuenta principal, la identidad de tu ISP y las reglas base de facturación para empezar a operar.
            </p>
          </div>

          <ol className="space-y-3" aria-label="Pasos de configuración">
            {STEPS.map((s) => {
              const Icon = s.icon
              const isCompleted = step > s.id
              const isCurrent = step === s.id
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    disabled={!isCompleted}
                    onClick={() => isCompleted && setStep(s.id)}
                    className={`w-full flex items-center gap-3.5 p-3 rounded-xl border text-left transition-all ${isCurrent
                        ? 'bg-card/80 border-brand-500/40 shadow-sm'
                        : isCompleted
                          ? 'bg-card/40 border-border/60 hover:bg-card/70 cursor-pointer'
                          : 'border-transparent opacity-60 cursor-default'
                      }`}
                  >
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${isCompleted
                          ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                          : isCurrent
                            ? 'bg-brand-600 text-white shadow-md shadow-brand-600/30'
                            : 'bg-secondary text-muted-foreground'
                        }`}
                    >
                      {isCompleted ? <Check className="w-4 h-4" /> : <Icon className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <p className={`text-sm font-semibold ${isCurrent || isCompleted ? 'text-foreground' : 'text-muted-foreground'}`}>
                        {s.title}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">{s.subtitle}</p>
                    </div>
                  </button>
                </li>
              )
            })}
          </ol>
        </div>
      </aside>

      {/* ── Panel derecho — formulario ── */}
      <main className="flex-1 flex items-center justify-center p-6 sm:p-10 overflow-y-auto">
        <div className="w-full max-w-xl animate-fade-in">
          {/* Header móvil */}
          <div className="lg:hidden mb-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-brand-600 rounded-xl flex items-center justify-center">
                <Wifi className="w-4 h-4 text-white" strokeWidth={2.5} />
              </div>
              <div>
                <p className="font-bold text-foreground">{previewBrand}</p>
                <p className="text-xs text-muted-foreground">
                  ISP<span className="font-bold text-red-500">SETUP</span> · Primer arranque
                </p>
              </div>
            </div>

            {/* Stepper compacto móvil */}
            <div className="grid grid-cols-3 gap-2">
              {STEPS.map((s) => {
                const isCompleted = step > s.id
                const isCurrent = step === s.id
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={!isCompleted}
                    onClick={() => isCompleted && setStep(s.id)}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors ${isCurrent
                        ? 'border-brand-500/50 bg-brand-500/10 text-foreground'
                        : isCompleted
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                          : 'border-border/60 text-muted-foreground opacity-60'
                      }`}
                  >
                    <span className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold bg-secondary/80 flex-shrink-0">
                      {isCompleted ? <Check className="w-3 h-3" /> : s.id + 1}
                    </span>
                    <span className="truncate">{s.shortTitle}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Encabezado del paso activo */}
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-400 mb-1">
              Paso {step + 1} de {STEPS.length}
            </p>
            <h2 className="text-2xl font-bold text-foreground">{STEPS[step].title}</h2>
            <p className="text-muted-foreground text-sm mt-1">
              {step === 0 && 'Crea el administrador principal con acceso completo al sistema.'}
              {step === 1 && 'Indica los datos de tu ISP y confirma tu región, zona horaria y moneda.'}
              {step === 2 && 'Configura el impuesto y el ciclo base de cobro antes de crear tus primeros clientes.'}
            </p>
          </div>

          <form onSubmit={onFormSubmit} className="space-y-5" id="setup-form" noValidate>
            {/* ════════════════════════════════════════════════════════════════
                PASO 1: CUENTA DE ADMINISTRADOR
               ════════════════════════════════════════════════════════════════ */}
            {step === 0 && (
              <div className="glass-card p-6 space-y-5 animate-fade-in">
                <div>
                  <label htmlFor="name" className="block text-sm font-medium text-foreground mb-1.5">
                    Tu nombre completo
                  </label>
                  <input
                    id="name"
                    type="text"
                    autoComplete="name"
                    placeholder="Ej. Carlos Mendoza"
                    className="input-field"
                    {...register('name')}
                  />
                  {errors.name && <p className="mt-1.5 text-xs text-destructive">{errors.name.message}</p>}
                </div>

                <div>
                  <label htmlFor="email" className="block text-sm font-medium text-foreground mb-1.5">
                    Email de acceso
                  </label>
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    placeholder="admin@tu-isp.com"
                    className="input-field"
                    {...register('email')}
                  />
                  {errors.email && <p className="mt-1.5 text-xs text-destructive">{errors.email.message}</p>}
                </div>

                <div>
                  <label htmlFor="password" className="block text-sm font-medium text-foreground mb-1.5">
                    Contraseña
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Mínimo 8 caracteres"
                      className="input-field pr-11"
                      {...register('password')}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {passwordValue && (
                    <div className="mt-2 space-y-1">
                      <div className="grid grid-cols-4 gap-1.5">
                        {[1, 2, 3, 4].map((lvl) => (
                          <div
                            key={lvl}
                            className={`h-1 rounded-full transition-colors ${strength.level >= lvl ? strength.color : 'bg-secondary'
                              }`}
                          />
                        ))}
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Seguridad: <span className="font-medium text-foreground">{strength.label}</span>
                      </p>
                    </div>
                  )}
                  {errors.password && <p className="mt-1.5 text-xs text-destructive">{errors.password.message}</p>}
                </div>

                <div>
                  <label htmlFor="confirm" className="block text-sm font-medium text-foreground mb-1.5">
                    Confirmar contraseña
                  </label>
                  <input
                    id="confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Repite tu contraseña"
                    className="input-field"
                    {...register('confirm')}
                  />
                  {errors.confirm && <p className="mt-1.5 text-xs text-destructive">{errors.confirm.message}</p>}
                </div>
              </div>
            )}

            {/* ════════════════════════════════════════════════════════════════
                PASO 2: EMPRESA Y LOCALIZACIÓN
               ════════════════════════════════════════════════════════════════ */}
            {step === 1 && (
              <div className="space-y-5 animate-fade-in">
                {/* Tarjeta Empresa */}
                <div className="glass-card p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-brand-400" />
                      Datos del ISP
                    </h3>
                    <span className="text-[11px] text-muted-foreground">Se usan en facturas y recibos PDF</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label htmlFor="company_name" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Nombre comercial del ISP
                      </label>
                      <input
                        id="company_name"
                        type="text"
                        placeholder="Ej. Fibra Norte S.A."
                        className="input-field"
                        {...register('company_name')}
                      />
                      {errors.company_name && <p className="mt-1 text-xs text-destructive">{errors.company_name.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="company_ruc" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        {taxIdLabel} <span className="normal-case font-normal">(opcional)</span>
                      </label>
                      <input
                        id="company_ruc"
                        type="text"
                        placeholder="Ej. 1790012345001"
                        className="input-field font-mono"
                        {...register('company_ruc')}
                      />
                      {errors.company_ruc && <p className="mt-1 text-xs text-destructive">{errors.company_ruc.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="company_phone" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Teléfono <span className="normal-case font-normal">(opcional)</span>
                      </label>
                      <input
                        id="company_phone"
                        type="tel"
                        placeholder="Ej. +593 99 123 4567"
                        className="input-field"
                        {...register('company_phone')}
                      />
                      {errors.company_phone && <p className="mt-1 text-xs text-destructive">{errors.company_phone.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="company_email" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Email comercial <span className="normal-case font-normal">(opcional)</span>
                      </label>
                      <input
                        id="company_email"
                        type="email"
                        placeholder="soporte@tu-isp.com"
                        className="input-field"
                        {...register('company_email')}
                      />
                      {errors.company_email && <p className="mt-1 text-xs text-destructive">{errors.company_email.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="company_address" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Dirección <span className="normal-case font-normal">(opcional)</span>
                      </label>
                      <input
                        id="company_address"
                        type="text"
                        placeholder="Ciudad, dirección principal"
                        className="input-field"
                        {...register('company_address')}
                      />
                      {errors.company_address && <p className="mt-1 text-xs text-destructive">{errors.company_address.message}</p>}
                    </div>
                  </div>
                </div>

                {/* Tarjeta Localización */}
                <div className="glass-card p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Globe className="w-4 h-4 text-brand-400" />
                      Región y moneda
                    </h3>
                    <span className="text-[11px] text-muted-foreground">Prellenado editable</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label htmlFor="country_preset" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        País (ajuste rápido)
                      </label>
                      <select
                        id="country_preset"
                        value={countryCode}
                        onChange={(e) => handleCountryChange(e.target.value)}
                        className="input-field"
                      >
                        <option value="OTHER">Personalizado (configurar manualmente)</option>
                        {COUNTRY_PRESETS.map((p) => (
                          <option key={p.code} value={p.code}>
                            {p.name} ({p.currencyCode} · {p.taxName} {p.taxRate}%)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-2">
                      <div className="flex items-center justify-between mb-1.5">
                        <label htmlFor="loc_timezone" className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                          Zona horaria
                        </label>
                        {currentTimezone === detectedTz && (
                          <span className="text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                            Detectada automáticamente
                          </span>
                        )}
                      </div>
                      <select id="loc_timezone" className="input-field font-mono" {...register('loc_timezone')}>
                        {timezoneOptions.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                      {errors.loc_timezone && <p className="mt-1 text-xs text-destructive">{errors.loc_timezone.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="loc_currency_code" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Código de moneda
                      </label>
                      <input
                        id="loc_currency_code"
                        type="text"
                        maxLength={10}
                        placeholder="USD"
                        className="input-field font-mono uppercase"
                        {...register('loc_currency_code')}
                      />
                      {errors.loc_currency_code && <p className="mt-1 text-xs text-destructive">{errors.loc_currency_code.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="loc_currency_symbol" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Símbolo de moneda
                      </label>
                      <input
                        id="loc_currency_symbol"
                        type="text"
                        maxLength={5}
                        placeholder="$"
                        className="input-field font-mono"
                        {...register('loc_currency_symbol')}
                      />
                      {errors.loc_currency_symbol && <p className="mt-1 text-xs text-destructive">{errors.loc_currency_symbol.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="loc_date_format" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Formato de fecha
                      </label>
                      <select id="loc_date_format" className="input-field" {...register('loc_date_format')}>
                        <option value="DD/MM/YYYY">DD/MM/AAAA</option>
                        <option value="MM/DD/YYYY">MM/DD/AAAA</option>
                        <option value="YYYY-MM-DD">AAAA-MM-DD</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="loc_time_format" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Formato de hora
                      </label>
                      <select id="loc_time_format" className="input-field" {...register('loc_time_format')}>
                        <option value="24H">24 horas</option>
                        <option value="12H">12 horas (AM/PM)</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ════════════════════════════════════════════════════════════════
                PASO 3: FACTURACIÓN INICIAL Y SUSPENSIÓN
               ════════════════════════════════════════════════════════════════ */}
            {step === 2 && (
              <div className="space-y-5 animate-fade-in">
                {/* Resumen vivo */}
                <div className="flex items-start gap-2.5 rounded-xl border border-brand-500/20 bg-brand-500/10 p-3.5 text-xs text-brand-300">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {describeBillingSummary(generationMode, paymentDay, graceDays, taxName, taxRate)}
                  </span>
                </div>

                {/* Impuesto y numeración */}
                <div className="glass-card p-6 space-y-4">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-brand-400" />
                    Impuesto y ciclo de cobro
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="fiscal_tax_name" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Impuesto
                      </label>
                      <input
                        id="fiscal_tax_name"
                        type="text"
                        maxLength={20}
                        placeholder="IVA"
                        className="input-field"
                        {...register('fiscal_tax_name')}
                      />
                      {errors.fiscal_tax_name && <p className="mt-1 text-xs text-destructive">{errors.fiscal_tax_name.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="fiscal_tax_rate" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Tasa (%)
                      </label>
                      <input
                        id="fiscal_tax_rate"
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        className="input-field font-mono"
                        {...register('fiscal_tax_rate', { valueAsNumber: true })}
                      />
                      {errors.fiscal_tax_rate && <p className="mt-1 text-xs text-destructive">{errors.fiscal_tax_rate.message}</p>}
                    </div>

                    <div>
                      <label htmlFor="fiscal_invoice_prefix" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Prefijo factura
                      </label>
                      <input
                        id="fiscal_invoice_prefix"
                        type="text"
                        maxLength={20}
                        placeholder="FAC-"
                        className="input-field font-mono"
                        {...register('fiscal_invoice_prefix')}
                      />
                      {errors.fiscal_invoice_prefix && <p className="mt-1 text-xs text-destructive">{errors.fiscal_invoice_prefix.message}</p>}
                    </div>
                  </div>

                  <hr className="border-border/50" />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label htmlFor="billing_generation_mode" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Cuándo se generan las facturas
                      </label>
                      <select
                        id="billing_generation_mode"
                        className="input-field"
                        {...register('billing_generation_mode')}
                      >
                        <option value="fixed_day">Día fijo del mes (igual para todos)</option>
                        <option value="cutoff_date">Día de corte de cada cliente</option>
                        <option value="billing_start">Inicio de facturación de cada cliente</option>
                      </select>
                    </div>

                    {generationMode === 'fixed_day' && (
                      <div>
                        <label htmlFor="billing_default_payment_day" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                          Día de emisión (1 a 28)
                        </label>
                        <input
                          id="billing_default_payment_day"
                          type="number"
                          min={1}
                          max={28}
                          className="input-field font-mono"
                          {...register('billing_default_payment_day', { valueAsNumber: true })}
                        />
                        {errors.billing_default_payment_day && (
                          <p className="mt-1 text-xs text-destructive">{errors.billing_default_payment_day.message}</p>
                        )}
                      </div>
                    )}

                    <div className={generationMode === 'fixed_day' ? '' : 'sm:col-span-2'}>
                      <label htmlFor="billing_default_grace_days" className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                        Plazo de pago / días de gracia
                      </label>
                      <input
                        id="billing_default_grace_days"
                        type="number"
                        min={0}
                        max={90}
                        className="input-field font-mono"
                        {...register('billing_default_grace_days', { valueAsNumber: true })}
                      />
                      {errors.billing_default_grace_days && (
                        <p className="mt-1 text-xs text-destructive">{errors.billing_default_grace_days.message}</p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Suspensión automática */}
                <div className="glass-card p-5">
                  <div className="flex items-start gap-4">
                    <label className="relative inline-flex items-center cursor-pointer select-none flex-shrink-0 mt-0.5">
                      <input
                        id="suspension_automatic"
                        type="checkbox"
                        className="sr-only peer"
                        {...register('suspension_automatic')}
                      />
                      <div className="w-11 h-6 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500" />
                    </label>
                    <div className="space-y-1">
                      <label htmlFor="suspension_automatic" className="text-sm font-medium text-foreground flex items-center gap-1.5 cursor-pointer">
                        <ShieldAlert className="w-4 h-4 text-amber-400" />
                        Suspensión automática de clientes morosos
                      </label>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {suspensionAuto
                          ? 'Activada: el sistema suspenderá automáticamente las cuentas con facturas vencidas.'
                          : 'Desactivada al inicio (recomendado mientras migras tus clientes). Podrás activarla luego en Ajustes.'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Error general */}
            {error && (
              <div className="rounded-lg bg-destructive/10 border border-destructive/30 px-4 py-3">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            )}

            {/* Botones de navegación */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              {step > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setStep((s) => Math.max(s - 1, 0))
                  }}
                  disabled={submitting}
                  className="btn-secondary"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Atrás
                </button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2.5 ml-auto">
                {step === STEPS.length - 1 && (
                  <button
                    type="button"
                    onClick={handleSkipBilling}
                    disabled={submitting}
                    className="px-3.5 py-2.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors disabled:opacity-50"
                  >
                    Omitir facturación
                  </button>
                )}

                {step < STEPS.length - 1 ? (
                  <button type="submit" className="btn-primary py-2.5 px-5">
                    Continuar
                    <ArrowRight className="w-4 h-4" />
                  </button>
                ) : (
                  <button type="submit" disabled={submitting} className="btn-primary py-2.5 px-5">
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Configurando...
                      </>
                    ) : (
                      <>
                        <Check className="w-4 h-4" />
                        Finalizar configuración
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </main>
    </div>
  )
}
