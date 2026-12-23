/**
 * Paso 2 del asistente: datos de la empresa y localización.
 */
import { UseFormRegister, FieldErrors } from 'react-hook-form'
import { Building2, Globe } from 'lucide-react'
import { TimezoneOption } from '@/lib/timezones'
import { COUNTRY_PRESETS } from '@/lib/setupPresets'
import type { SetupForm } from './setupSchema'
interface StepCompanyProps {
  register: UseFormRegister<SetupForm>
  errors: FieldErrors<SetupForm>
  countryCode: string
  handleCountryChange: (code: string) => void
  detectedTz: string
  taxIdLabel: string
  timezoneOptions: TimezoneOption[]
  currentTimezone: string
}

export function StepCompany({ register, errors, countryCode, handleCountryChange, detectedTz, taxIdLabel, timezoneOptions, currentTimezone }: StepCompanyProps) {
  return (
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
  )
}
