import { Loader2, CreditCard } from 'lucide-react'
import type { ClientFormCtx } from '../useClientForm'
import { formatIsoDate, invoiceStatusLabel } from '../schema'


/** Paso 5: parámetros de facturación y simulación. */
export function StepBilling({ ctx }: { ctx: ClientFormCtx }) {
  const { client, dueDateSettings, generateInvoiceMutation, getSimulation, invoiceGenMessage, invoicePreview, isEdit, register, setInvoiceGenMessage, watchCreatedAt, watchDiaPago } = ctx
  return (
    <div className="space-y-5 max-w-3xl mx-auto py-4 animate-fade-in">
      <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
        <CreditCard className="w-4 h-4" /> Preferencias y Simulación de Facturación
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Panel Preferencias */}
        <div className="glass-card p-5 border border-border/60 space-y-4 bg-secondary/10">

          {/* Fecha de Inicio Facturación */}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Inicio Facturación</label>
              <input type="date" {...register('billing_start')} className="input-field font-sans text-xs cursor-pointer" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Día Inicio Período</label>
              <input type="number" min="1" max="31" {...register('billing_period_start_day')} className="input-field font-mono text-xs font-bold" />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Tipo de Facturación</label>
              <select {...register('billing_type')} className="input-field font-sans text-xs cursor-pointer">
                <option value="forward">Prepago</option>
                <option value="backward">Postpago</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Anticipación (Días)</label>
              <input type="number" min="0" {...register('invoice_advance_days')} className="input-field font-mono text-xs font-bold" />
            </div>
          </div>
          <div className="border-t border-border/40 pt-3 space-y-3">

            {/* Usar crédito automáticamente */}
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-foreground block">Usar Crédito Automático</span>
                <span className="text-[10px] text-muted-foreground">Consumir saldo a favor en facturas recurrentes</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer select-none">
                <input type="checkbox" {...register('use_auto_credit')} className="sr-only peer" />
                <div className="w-9 h-5 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"></div>
              </label>
            </div>

            {/* Prorrateo separado */}
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-foreground block">Prorratear Inicial Separado</span>
                <span className="text-[10px] text-muted-foreground">Facturar el período parcial de forma independiente</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer select-none">
                <input type="checkbox" {...register('separate_proration')} className="sr-only peer" />
                <div className="w-9 h-5 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"></div>
              </label>
            </div>

            {/* Aprobar y enviar facturas automáticamente */}
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-foreground block">Aprobar y enviar facturas automáticamente</span>
                <span className="text-[10px] text-muted-foreground">Las facturas se aprueban sin revisión; el envío al cliente llegará con la integración de WhatsApp</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer select-none">
                <input type="checkbox" {...register('auto_approve_send')} className="sr-only peer" />
                <div className="w-9 h-5 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"></div>
              </label>
            </div>

            {/* Detener la facturación si está suspendido */}
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-foreground block">Detener la facturación si está suspendido</span>
                <span className="text-[10px] text-muted-foreground">No generar facturas nuevas mientras el servicio esté suspendido</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer select-none">
                <input type="checkbox" {...register('stop_billing_when_suspended')} className="sr-only peer" />
                <div className="w-9 h-5 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"></div>
              </label>
            </div>
          </div>
        </div>

        {/* Simulación de Facturación */}
        <div className="glass-card p-5 border border-border/60 bg-secondary/10 space-y-3 flex flex-col justify-between">
          {isEdit && client?.plan_activo ? (
            invoicePreview ? (
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-brand-400 uppercase tracking-wider">
                  Facturación Proyectada
                </div>
                <p className="text-[10px] text-muted-foreground -mt-2">
                  {dueDateSettings?.billing_due_mode === 'cutoff_date'
                    ? 'Vencimiento = fecha de corte del cliente (Ajustes → Facturación).'
                    : `Vencimiento = emisión + ${dueDateSettings?.billing_default_grace_days ?? 10} días (Ajustes → Facturación).`}
                </p>

                {/* Factura actual: la del periodo más antiguo aún sin pagar */}
                <div className="bg-brand-500/10 border border-brand-500/20 rounded-xl p-3.5 space-y-2">
                  <div className="flex justify-between items-center pb-1.5 border-b border-brand-500/10">
                    <span className="text-[10px] font-bold text-brand-300 uppercase">
                      {invoicePreview.current.invoice_status ? 'Factura actual' : 'Próxima factura'}
                    </span>
                    <span className="text-sm font-mono font-black text-brand-400">
                      ${invoicePreview.current.amount.toFixed(2)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 text-[10px] text-muted-foreground">
                    <span>Plan:</span>
                    <span className="text-right text-foreground font-medium">{invoicePreview.plan_name}</span>

                    <span>Período:</span>
                    <span className="text-right text-foreground font-mono">{invoicePreview.current.period}</span>

                    <span>Fecha Vencimiento:</span>
                    <span className="text-right text-foreground font-mono">{formatIsoDate(invoicePreview.current.due_date)}</span>

                    {invoicePreview.current.is_prorated && (
                      <>
                        <span>Monto:</span>
                        <span className="text-right text-brand-400 font-medium">Prorrateado (alta a mitad de periodo)</span>
                      </>
                    )}

                    {invoicePreview.current.invoice_status && (
                      <>
                        <span>Estado:</span>
                        <span className="text-right text-foreground font-medium">
                          {invoiceStatusLabel(invoicePreview.current.invoice_status)}
                        </span>
                      </>
                    )}
                  </div>

                  {invoicePreview.current.can_generate ? (
                    <div className="pt-2 border-t border-brand-500/10 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setInvoiceGenMessage(null)
                          generateInvoiceMutation.mutate()
                        }}
                        disabled={generateInvoiceMutation.isPending}
                        className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 disabled:opacity-60 disabled:cursor-not-allowed text-white text-[11px] font-semibold py-1.5 cursor-pointer transition-colors"
                      >
                        {generateInvoiceMutation.isPending ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CreditCard className="w-3.5 h-3.5" />
                        )}
                        Generar Factura
                      </button>
                      {invoiceGenMessage && (
                        <p className={`text-[10px] text-center ${invoiceGenMessage.type === 'success' ? 'text-emerald-500' : 'text-destructive'}`}>
                          {invoiceGenMessage.text}
                        </p>
                      )}
                    </div>
                  ) : invoicePreview.current.invoice_status && invoicePreview.current.invoice_status !== 'paid' ? (
                    <p className="pt-2 border-t border-brand-500/10 text-[10px] text-center text-muted-foreground">
                      Ya generada — se marca como pagada desde Pagos.
                    </p>
                  ) : null}
                </div>

                {/* Proyección del siguiente periodo */}
                <div className="bg-secondary/10 border border-border/40 rounded-xl p-3.5 space-y-2">
                  <div className="flex justify-between items-center pb-1.5 border-b border-border/20">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase">
                      Proyección siguiente
                    </span>
                    <span className="text-sm font-mono font-bold text-foreground">
                      ${invoicePreview.next.amount.toFixed(2)}/mes
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 text-[10px] text-muted-foreground">
                    <span>Período:</span>
                    <span className="text-right text-foreground font-mono">{invoicePreview.next.period}</span>

                    <span>Vencimiento estimado:</span>
                    <span className="text-right text-foreground font-mono">{formatIsoDate(invoicePreview.next.due_date)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-[10px] text-muted-foreground text-center py-6">
                Cargando facturación proyectada…
              </div>
            )
          ) : (
          (() => {
            const { firstInvoice, nextInvoice } = getSimulation()
            return (
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-brand-400 uppercase tracking-wider">
                  Facturación Proyectada
                </div>
                <p className="text-[10px] text-muted-foreground -mt-2">
                  {dueDateSettings?.billing_due_mode === 'cutoff_date'
                    ? 'Vencimiento = fecha de corte del cliente (Ajustes → Facturación).'
                    : `Vencimiento = emisión + ${dueDateSettings?.billing_default_grace_days ?? 10} días (Ajustes → Facturación).`}
                </p>

                {/* Primera factura después del cambio */}
                <div className="bg-brand-500/10 border border-brand-500/20 rounded-xl p-3.5 space-y-2">
                  <div className="flex justify-between items-center pb-1.5 border-b border-brand-500/10">
                    <span className="text-[10px] font-bold text-brand-300 uppercase">
                      Primera factura después del cambio
                    </span>
                    <span className="text-sm font-mono font-black text-brand-400">
                      ${firstInvoice.monto.toFixed(2)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 text-[10px] text-muted-foreground">
                    <span>Plan:</span>
                    <span className="text-right text-foreground font-medium">{firstInvoice.nombrePlan}</span>

                    <span>Período:</span>
                    <span className="text-right text-foreground font-mono">
                      {firstInvoice.periodoDesde} al {firstInvoice.periodoHasta}
                    </span>

                    <span>Fecha Emisión:</span>
                    <span className="text-right text-foreground font-mono">{firstInvoice.fechaCreacion}</span>

                    <span>Fecha Vencimiento:</span>
                    <span className="text-right text-foreground font-mono">{firstInvoice.fechaVencimiento}</span>

                    <span>Fecha de Corte:</span>
                    <span className="text-right text-foreground font-mono">
                      {watchDiaPago === 'registro'
                      ? watchCreatedAt
                        ? `Día ${new Date(watchCreatedAt + 'T12:00:00').getDate()}`
                        : 'Fecha de registro'
                      : watchDiaPago
                        ? `Día ${watchDiaPago} de cada mes`
                        : '—'}
                      </span>
                  </div>
                </div>

                {/* Facturas siguientes */}
                <div className="bg-secondary/10 border border-border/40 rounded-xl p-3.5 space-y-2">
                  <div className="flex justify-between items-center pb-1.5 border-b border-border/20">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase">
                      Facturas siguientes
                    </span>
                    <span className="text-sm font-mono font-bold text-foreground">
                      ${nextInvoice.monto.toFixed(2)}/mes
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 text-[10px] text-muted-foreground">
                    <span>Plan:</span>
                    <span className="text-right text-foreground font-medium">{nextInvoice.nombrePlan}</span>

                    <span>Período Estimado:</span>
                    <span className="text-right text-foreground font-mono">
                      {nextInvoice.periodoDesde} al {nextInvoice.periodoHasta}
                    </span>

                    <span>Fecha Emisión:</span>
                    <span className="text-right text-foreground font-mono">{nextInvoice.fechaCreacion}</span>

                    <span>Fecha Vencimiento:</span>
                    <span className="text-right text-foreground font-mono">{nextInvoice.fechaVencimiento}</span>

                    <span>Fecha de Corte:</span>
                    <span className="text-right text-foreground font-mono">
                      {watchDiaPago === 'registro'
                      ? watchCreatedAt
                        ? `Día ${new Date(watchCreatedAt + 'T12:00:00').getDate()}`
                        : 'Fecha de registro'
                      : watchDiaPago
                        ? `Día ${watchDiaPago} de cada mes`
                        : '—'}
                      </span>
                  </div>
                </div>
              </div>
            )
          })()
          )}
        </div>
      </div>
    </div>
  )
}
