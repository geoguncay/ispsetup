import { X, Loader2, Layers, Plus, Search } from 'lucide-react'
import type { ClientFormCtx } from '../useClientForm'
import { SignupTermsCard } from './SignupTermsCard'


/** Paso 4: plan de internet, fecha de corte y servicios de valor agregado. */
export function StepPlan({ ctx }: { ctx: ClientFormCtx }) {
  const { client, customServices, cutoffDates, errors, isChangingPlan, isEdit, isLoadingPlanChangePreview, planChangeMode, planChangePreview, plans, register, selectedCustomServiceIds, selectedPlanId, serviceSearch, setPlanChangeMode, setServiceSearch, setShowServiceDropdown, setValue, showServiceDropdown, signup, watchBillingStart, watchCreatedAt, watchDiaPago } = ctx
  return (
    <div className="space-y-5 max-w-3xl mx-auto py-4 animate-fade-in">
      <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
        <Layers className="w-4 h-4" /> Selección de Plan y Servicios Adicionales
      </div>

      <div className="grid grid-cols-1 md:grid-cols-5 gap-5">
        {/* Selección de Plan */}
        <div className="glass-card p-5 border border-border/60 bg-secondary/10 md:col-span-3 space-y-4">
          {!isEdit ? (
            <div>
              <label className="block text-sm font-semibold text-brand-400 uppercase tracking-wider mb-2">
                Plan de Internet inicial *
              </label>
              <select {...register('plan_id')} className="input-field cursor-pointer font-sans">
                <option value="">Seleccione un plan inicial</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} (${Number(p.price).toFixed(2)})</option>
                ))}
              </select>
              {errors.plan_id && <p className="text-xs text-destructive mt-1">{errors.plan_id.message}</p>}

              {/* Detalle básico del plan seleccionado */}
              {(() => {
                const selectedPlanObj = plans.find((p) => p.id === selectedPlanId)
                if (!selectedPlanObj) return null
                return (
                  <div className="bg-brand-500/5 border border-brand-500/20 rounded-xl p-3.5 space-y-1.5 mt-3 animate-fade-in">
                    <div className="text-[10px] font-bold text-brand-300 uppercase tracking-wider">
                      Detalle del Plan
                    </div>
                    <div className="text-xs font-bold text-foreground">
                      {selectedPlanObj.name}
                    </div>
                    <div className="text-xs font-mono font-bold text-brand-400">
                      ${Number(selectedPlanObj.price).toFixed(2)}/mes
                    </div>
                    {(selectedPlanObj.speed_down_mbps !== undefined || selectedPlanObj.speed_up_mbps !== undefined) && (
                      <div className="text-[10px] text-muted-foreground flex gap-3 font-medium">
                        <span>📥 Down: {selectedPlanObj.speed_down_mbps || 0} Mbps</span>
                        <span>📤 Up: {selectedPlanObj.speed_up_mbps || 0} Mbps</span>
                      </div>
                    )}
                  </div>
                )
              })()}
            </div>
          ) : (
            <div className="space-y-3">
              <label className="block text-sm font-semibold text-brand-400 uppercase tracking-wider">
                Plan Contratado
              </label>
              {!client?.plan_activo && (
                <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5 font-medium">
                  Sin plan activo — selecciona uno para asignarlo al guardar.
                </div>
              )}

              {client?.plan_activo && (
                <div className="bg-secondary/35 border border-border/50 rounded-lg p-3">
                  <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider block mb-1">Plan actual</span>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-foreground">{client.plan_activo.name}</span>
                    <span className="text-xs font-mono font-bold text-brand-400">${Number(client.plan_activo.price).toFixed(2)}/mes</span>
                  </div>
                </div>
              )}

              <select {...register('plan_id')} className="input-field cursor-pointer font-mono">
                {!client?.plan_activo && <option value="">Sin plan (asignar después)</option>}
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} (${Number(p.price).toFixed(2)})</option>
                ))}
              </select>

              {/* Detalle del plan seleccionado: siempre visible mientras no se esté
                  calculando un cambio real (primera asignación, o mismo plan actual).
                  Cuando sí hay un cambio de plan en curso, "Detalle del cambio" más abajo
                  ya incluye este mismo detalle junto con el cálculo. */}
              {!isChangingPlan && (() => {
                const selectedPlanObj = plans.find((p) => p.id === selectedPlanId)
                if (!selectedPlanObj) return null
                return (
                  <div className="bg-brand-500/5 border border-brand-500/20 rounded-xl p-3.5 space-y-1.5 animate-fade-in">
                    <div className="text-[10px] font-bold text-brand-300 uppercase tracking-wider">Detalle del Plan</div>
                    <div className="text-xs font-bold text-foreground">{selectedPlanObj.name}</div>
                    <div className="text-xs font-mono font-bold text-brand-400">${Number(selectedPlanObj.price).toFixed(2)}/mes</div>
                    {(selectedPlanObj.speed_down_mbps !== undefined || selectedPlanObj.speed_up_mbps !== undefined) && (
                      <div className="text-[10px] text-muted-foreground flex gap-3 font-medium">
                        <span>📥 Down: {selectedPlanObj.speed_down_mbps || 0} Mbps</span>
                        <span>📤 Up: {selectedPlanObj.speed_up_mbps || 0} Mbps</span>
                      </div>
                    )}
                  </div>
                )
              })()}

              {isChangingPlan && (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider">¿Cuándo aplicar el cambio?</label>
                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      onClick={() => setPlanChangeMode('immediate')}
                      className={`text-left p-2.5 rounded-lg border transition-all ${
                        planChangeMode === 'immediate' ? 'border-brand-500 bg-brand-500/10' : 'border-border hover:bg-secondary/40'
                      }`}
                    >
                      <span className="text-xs font-semibold text-foreground block">Cambio inmediato</span>
                      <span className="text-[10px] text-muted-foreground">Se aplica ahora, con ajuste prorrateado por los días restantes del periodo.</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlanChangeMode('next_period')}
                      className={`text-left p-2.5 rounded-lg border transition-all ${
                        planChangeMode === 'next_period' ? 'border-brand-500 bg-brand-500/10' : 'border-border hover:bg-secondary/40'
                      }`}
                    >
                      <span className="text-xs font-semibold text-foreground block">Al iniciar nuevo periodo</span>
                      <span className="text-[10px] text-muted-foreground">Conserva el plan actual hasta la próxima factura; ahí se aplica completo, sin prorrateo.</span>
                    </button>
                  </div>
                </div>
              )}

              {isChangingPlan && (
                isLoadingPlanChangePreview ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground py-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Calculando...
                  </div>
                ) : planChangePreview ? (
                  <div className="bg-brand-500/5 border border-brand-500/20 rounded-xl p-3.5 space-y-1.5 animate-fade-in">
                    <div className="text-[10px] font-bold text-brand-300 uppercase tracking-wider">Detalle del cambio</div>
                    <div className="text-xs font-bold text-foreground">
                      {planChangePreview.new_plan.name} — ${Number(planChangePreview.new_plan.price).toFixed(2)}/mes
                    </div>
                    {(planChangePreview.new_plan.speed_down_mbps !== undefined || planChangePreview.new_plan.speed_up_mbps !== undefined) && (
                      <div className="text-[10px] text-muted-foreground flex gap-3 font-medium">
                        <span>📥 Down: {planChangePreview.new_plan.speed_down_mbps || 0} Mbps</span>
                        <span>📤 Up: {planChangePreview.new_plan.speed_up_mbps || 0} Mbps</span>
                      </div>
                    )}
                    {planChangeMode === 'immediate' ? (
                      <div className="flex items-center justify-between text-xs pt-1.5 border-t border-border/40">
                        <span className="text-muted-foreground">
                          {planChangePreview.immediate_adjustment_amount >= 0 ? 'Cargo de ajuste' : 'Crédito a favor'}
                          {' '}({planChangePreview.days_remaining} de {planChangePreview.days_in_period} días restantes)
                        </span>
                        <span className={`font-mono font-bold ${planChangePreview.immediate_adjustment_amount >= 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                          ${Math.abs(planChangePreview.immediate_adjustment_amount).toFixed(2)}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between text-xs pt-1.5 border-t border-border/40">
                        <span className="text-muted-foreground">Se facturará desde el próximo periodo</span>
                        <span className="font-mono font-bold text-foreground">${planChangePreview.next_period_amount.toFixed(2)}</span>
                      </div>
                    )}
                  </div>
                ) : null
              )}
            </div>
          )}

          {/* Fecha de corte */}
          <div className="border-t border-border/40 pt-3 space-y-1.5">
            <label className="block text-xs font-semibold text-brand-400 uppercase tracking-wider">
              Fecha de corte
            </label>
            <select
              value={watchDiaPago ?? 'registro'}
              onChange={(e) => {
                const val = e.target.value
                setValue('dia_pago', val, { shouldDirty: true })
                if (val === 'registro') {
                  if (watchCreatedAt) {
                    setValue('billing_period_start_day', new Date(watchCreatedAt + 'T12:00:00').getDate(), { shouldDirty: true })
                  }
                } else {
                  setValue('billing_period_start_day', Number(val), { shouldDirty: true })
                }
              }}
              className="input-field cursor-pointer font-sans text-sm"
            >
              <option value="registro">Fecha de registro del cliente</option>
              {cutoffDates.map((dia) => (
                <option key={dia} value={String(dia)}>Día {dia} de cada mes</option>
              ))}
            </select>
            {watchDiaPago === 'registro' && watchCreatedAt ? (
              <p className="text-[10px] text-brand-400">
                → Día {new Date(watchCreatedAt + 'T12:00:00').getDate()} del mes (fecha de registro)
              </p>
            ) : (
              <p className="text-[10px] text-muted-foreground">
                Día del mes en que se genera el corte y envío de cobros.
              </p>
            )}
          </div>
        </div>

        {/* Servicios de Valor Agregado */}
        <div className="glass-card p-5 border border-border/60 bg-secondary/10 md:col-span-2 space-y-4 overflow-y-auto max-h-[480px]">
          <div>
            <label className="block text-sm font-semibold text-brand-400 uppercase tracking-wider mb-1">
              Servicios Adicionales
            </label>
            <p className="text-xs text-muted-foreground leading-relaxed font-medium">
              Busca y agrega servicios adicionales. Estos se sumarán al cobro de su plan mensual.
            </p>
          </div>

          {customServices.length === 0 ? (
            <p className="text-xs text-muted-foreground italic bg-secondary/20 p-3 rounded-lg border border-border/40 text-center">
              No hay servicios adicionales activos configurados en el catálogo.
            </p>
          ) : (
            <>
              {/* Buscador para agregar servicios */}
              <div className="relative">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={serviceSearch}
                    onChange={(e) => {
                      setServiceSearch(e.target.value)
                      setShowServiceDropdown(true)
                    }}
                    onFocus={() => setShowServiceDropdown(true)}
                    placeholder="Buscar servicio para agregar..."
                    className="input-field pl-9 text-xs"
                  />
                </div>

                {showServiceDropdown && (() => {
                  const available = customServices.filter((cs) =>
                    !selectedCustomServiceIds.includes(cs.id) &&
                    cs.name.toLowerCase().includes(serviceSearch.toLowerCase())
                  )
                  return (
                    <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-secondary border border-border rounded-lg shadow-xl max-h-48 overflow-y-auto">
                      {available.length === 0 ? (
                        <div className="p-3 text-xs text-muted-foreground italic text-center">
                          {selectedCustomServiceIds.length === customServices.length
                            ? 'Ya se agregaron todos los servicios disponibles'
                            : 'No se encontraron servicios'}
                        </div>
                      ) : (
                        available.map((cs) => (
                          <button
                            key={cs.id}
                            type="button"
                            onClick={() => {
                              setValue(
                                'custom_service_ids',
                                [...selectedCustomServiceIds, cs.id],
                                { shouldDirty: true },
                              )
                              setServiceSearch('')
                              setShowServiceDropdown(false)
                            }}
                            className="w-full text-left px-4 py-2.5 hover:bg-secondary-hover border-b border-border/30 last:border-b-0 flex items-center justify-between gap-2 text-xs cursor-pointer"
                          >
                            <span className="font-semibold text-foreground flex items-center gap-1.5 flex-wrap">
                              <Plus className="w-3 h-3 text-brand-400 shrink-0" />
                              {cs.name}
                              <span className={`text-[8px] font-bold uppercase px-1.5 py-0.2 rounded border ${cs.recurring
                                ? 'bg-blue-500/10 border-blue-500/20 text-blue-400'
                                : 'bg-purple-500/10 border-purple-500/20 text-purple-400'
                                }`}>
                                {cs.recurring ? 'Mensual' : 'Pago Único'}
                              </span>
                            </span>
                            <span className="text-[10px] font-mono font-bold text-brand-400 bg-brand-500/10 px-1.5 py-0.5 rounded shrink-0">
                              +${Number(cs.price).toFixed(2)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )
                })()}
              </div>

              {/* Servicios ya agregados */}
              {selectedCustomServiceIds.length === 0 ? (
                <p className="text-xs text-muted-foreground italic font-sans">
                  Aún no se han agregado servicios adicionales.
                </p>
              ) : (
                <div className="space-y-2">
                  {selectedCustomServiceIds.map((csId) => {
                    const cs = customServices.find((s) => s.id === csId)
                    if (!cs) return null
                    return (
                      <div
                        key={cs.id}
                        className="flex items-start justify-between gap-3 p-3 rounded-xl border border-brand-500/50 shadow-lg shadow-brand-500/5 bg-brand-500/5"
                      >
                        <div className="space-y-0.5">
                          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5 flex-wrap">
                            {cs.name}
                            <span className="text-[10px] font-mono font-bold text-brand-400 bg-brand-500/10 px-1.5 py-0.5 rounded">
                              +${Number(cs.price).toFixed(2)}
                            </span>
                            <span className={`text-[8px] font-bold uppercase px-1.5 py-0.2 rounded border ${cs.recurring
                              ? 'bg-blue-500/10 border-blue-500/20 text-blue-400'
                              : 'bg-purple-500/10 border-purple-500/20 text-purple-400'
                              }`}>
                              {cs.recurring ? 'Mensual' : 'Pago Único'}
                            </span>
                          </span>
                          {cs.description && (
                            <span className="text-[11px] text-muted-foreground leading-normal block">
                              {cs.description}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setValue(
                              'custom_service_ids',
                              selectedCustomServiceIds.filter((id) => id !== cs.id),
                              { shouldDirty: true },
                            )
                          }}
                          className="p-1 text-muted-foreground hover:text-destructive transition-colors cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {!isEdit && <SignupTermsCard signup={signup} hasPlan={!!selectedPlanId} billingStart={watchBillingStart} />}
    </div>
  )
}
