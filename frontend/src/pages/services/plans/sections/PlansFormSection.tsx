/**
 * Diálogo de creación y edición del plan, con pestañas.
 */
import { Dispatch, SetStateAction } from 'react'
import { UseMutationResult } from '@tanstack/react-query'
import { SlidersHorizontal, Gauge } from 'lucide-react'
import { type FieldErrors, UseFormHandleSubmit, UseFormRegister } from 'react-hook-form'
import { computePriceBreakdown } from '@/lib/pricing'
import { type PlanStatus } from '@/lib/plans'
import { Checkbox, ErrorBox, Field, FormActions, Modal, Tabs } from '../../shared'
import { type ApplyOptions } from '../../changes/changes'
import { Plan, InstallationOption, PlanFormData, FormTab, STATUS_HINTS, toggleClass, formatKbps, hasAdvancedConfig } from '../planModel'
type SaveVars = { data: PlanFormData; options?: ApplyOptions }

interface PlansFormSectionProps {
  dialogOpen: boolean
  editingPlan: Plan | null
  errorMessage: string | null
  errors: FieldErrors<PlanFormData>
  formTaxRate: number
  globalTaxRate: number
  handleSubmit: UseFormHandleSubmit<PlanFormData>
  installationOptions: InstallationOption[]
  onInvalid: (formErrors: FieldErrors<PlanFormData>) => void
  priceBreakdown: ReturnType<typeof computePriceBreakdown>
  register: UseFormRegister<PlanFormData>
  saveMutation: UseMutationResult<void, unknown, SaveVars>
  setAdvancedModalOpen: Dispatch<SetStateAction<boolean>>
  setDialogOpen: Dispatch<SetStateAction<boolean>>
  setTab: Dispatch<SetStateAction<FormTab>>
  submitPlan: (data: PlanFormData) => void
  tab: FormTab
  tabErrors: (t: FormTab) => boolean
  taxName: string
  watchBurst: Pick<PlanFormData, 'burst_limit_down_kbps' | 'burst_limit_up_kbps' | 'burst_threshold_down_kbps' | 'burst_threshold_up_kbps' | 'burst_time_seconds'>
  watchDownKbps: PlanFormData['speed_down_kbps']
  watchFupEnabled: PlanFormData['fup_enabled']
  watchFupReductionPercent: PlanFormData['fup_reduction_percent']
  watchFupReductionType: PlanFormData['fup_reduction_type']
  watchStatus: PlanFormData['status']
  watchUpKbps: PlanFormData['speed_up_kbps']
}

export function PlansFormSection({ dialogOpen, editingPlan, errorMessage, errors, formTaxRate, globalTaxRate, handleSubmit, installationOptions, onInvalid, priceBreakdown, register, saveMutation, setAdvancedModalOpen, setDialogOpen, setTab, submitPlan, tab, tabErrors, taxName, watchBurst, watchDownKbps, watchFupEnabled, watchFupReductionPercent, watchFupReductionType, watchStatus, watchUpKbps }: PlansFormSectionProps) {
  return (
    <>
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

    </>
  )
}
