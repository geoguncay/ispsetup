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
import { Wifi, Loader2, Check, ArrowRight, ArrowLeft, Sparkles } from 'lucide-react'
import axios from 'axios'
import { useAuthStore } from '@/stores/authStore'
import { setupSchema, STEPS, STEP_FIELDS, type SetupForm } from './setup/setupSchema'
import { getPasswordStrength } from './setup/setupHelpers'
import { StepAdmin } from './setup/StepAdmin'
import { StepCompany } from './setup/StepCompany'
import { StepBilling } from './setup/StepBilling'
import { TIMEZONE_OPTIONS, detectBrowserTimezone, formatTimezoneOption } from '@/lib/timezones'
import { detectPresetByTimezone, findPresetByCode } from '@/lib/setupPresets'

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
              <StepAdmin
                register={register}
                errors={errors}
                showPassword={showPassword}
                setShowPassword={setShowPassword}
                strength={strength}
                passwordValue={passwordValue}
              />
            )}

            {/* ════════════════════════════════════════════════════════════════
                PASO 2: EMPRESA Y LOCALIZACIÓN
               ════════════════════════════════════════════════════════════════ */}
            {step === 1 && (
              <StepCompany
                register={register}
                errors={errors}
                countryCode={countryCode}
                handleCountryChange={handleCountryChange}
                detectedTz={detectedTz}
                taxIdLabel={taxIdLabel}
                timezoneOptions={timezoneOptions}
                currentTimezone={currentTimezone}
              />
            )}

            {/* ════════════════════════════════════════════════════════════════
                PASO 3: FACTURACIÓN INICIAL Y SUSPENSIÓN
               ════════════════════════════════════════════════════════════════ */}
            {step === 2 && (
              <StepBilling
                register={register}
                errors={errors}
                generationMode={generationMode}
                paymentDay={paymentDay}
                graceDays={graceDays}
                suspensionAuto={suspensionAuto}
                taxName={taxName}
                taxRate={taxRate}
              />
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
