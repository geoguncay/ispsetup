/**
 * Paso 3 del asistente: facturación inicial y suspensión automática.
 */
import { UseFormRegister, FieldErrors } from 'react-hook-form'
import { Receipt, Info, ShieldAlert } from 'lucide-react'
import type { SetupForm } from './setupSchema'
import { describeBillingSummary } from './setupHelpers'
interface StepBillingProps {
  register: UseFormRegister<SetupForm>
  errors: FieldErrors<SetupForm>
  generationMode: SetupForm['billing_generation_mode']
  paymentDay: number
  graceDays: number
  taxName: string
  taxRate: number
  suspensionAuto: boolean
}

export function StepBilling({ register, errors, generationMode, paymentDay, graceDays, taxName, taxRate, suspensionAuto }: StepBillingProps) {
  return (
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
  )
}
