import { BadgePercent, Wrench } from 'lucide-react'
import { describePromotion } from '../signupTerms'
import type { ChargeMode, SignupTerms } from '../signupTerms'

const label = 'block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1'

function addMonthsLabel(start: string | null | undefined, months: number): string {
  const base = start ? new Date(`${start}T12:00:00`) : new Date()
  base.setMonth(base.getMonth() + months)
  return base.toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

/** Paso 4 (alta): promoción e instalación pactada. El resumen muestra cómo quedan las facturas. */
export function SignupTermsCard({ signup, hasPlan, billingStart }: { signup: SignupTerms; hasPlan: boolean; billingStart: string | null | undefined }) {
  const { promotions, promotionId, setPromotionId, installationTypes, installation, installationType, setInstallation, amountChanged, missingReason, preview } = signup
  const promotion = promotions.find((p) => p.id === promotionId)
  const isFree = installationType?.mode === 'free_commitment'
  const commitment = Math.max(promotion?.commitment_months ?? 0, installationType?.commitment_months ?? 0)

  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
      <div className="glass-card space-y-3 border border-border/60 bg-secondary/10 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-brand-400">
          <BadgePercent className="h-4 w-4" /> Promoción
        </div>
        <select value={promotionId} onChange={(e) => setPromotionId(e.target.value)} className="input-field" disabled={!hasPlan}>
          <option value="">{hasPlan ? (promotions.length ? 'Sin promoción' : 'No hay promociones vigentes para este plan') : 'Elige primero el plan'}</option>
          {promotions.map((p) => (
            <option key={p.id} value={p.id}>{p.name} · {describePromotion(p)}</option>
          ))}
        </select>
        {promotion?.commitment_months ? (
          <p className="text-[11px] text-amber-400">Exige permanencia de {promotion.commitment_months} meses.</p>
        ) : null}
        <p className="text-[11px] text-muted-foreground">
          Se copia como descuento del cliente: si la promoción cambia después, lo pactado se mantiene.
        </p>
      </div>

      <div className="glass-card space-y-3 border border-border/60 bg-secondary/10 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-brand-400">
          <Wrench className="h-4 w-4" /> Instalación
        </div>
        <select
          value={installation?.installation_type_id ?? ''}
          onChange={(e) => setInstallation(e.target.value
            ? { installation_type_id: e.target.value, charge_mode: 'first_invoice', charged_amount: '', price_change_reason: '' }
            : null)}
          className="input-field"
        >
          <option value="">Ninguna</option>
          {installationTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · {t.mode === 'free_commitment' ? `gratis (ref. $${Number(t.price).toFixed(2)})` : `$${Number(t.price).toFixed(2)}`}
            </option>
          ))}
        </select>

        {installation && installationType && !isFree && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className={label}>Monto ($)</span>
              <input
                type="number" min={0} step="0.01" className="input-field font-mono"
                placeholder={Number(installationType.price).toFixed(2)}
                value={installation.charged_amount}
                onChange={(e) => setInstallation({ ...installation, charged_amount: e.target.value })}
              />
            </label>
            <label className="block">
              <span className={label}>Cobro</span>
              <select
                className="input-field" value={installation.charge_mode}
                onChange={(e) => setInstallation({ ...installation, charge_mode: e.target.value as ChargeMode })}
              >
                <option value="first_invoice">En la 1.ª factura</option>
                <option value="separate_invoice">Factura aparte</option>
              </select>
            </label>
            {amountChanged && (
              <label className="col-span-2 block">
                <span className={label}>Motivo del cambio de monto *</span>
                <input
                  className="input-field" maxLength={255} value={installation.price_change_reason}
                  onChange={(e) => setInstallation({ ...installation, price_change_reason: e.target.value })}
                  placeholder="Cliente referido, cortesía, recargo por distancia…"
                />
                {missingReason && <span className="mt-1 block text-[11px] text-destructive">Obligatorio al cambiar el monto.</span>}
              </label>
            )}
          </div>
        )}
        {isFree && (
          <p className="text-[11px] text-muted-foreground">
            Va en la primera factura con el precio de referencia y 100 % de descuento.
          </p>
        )}
        {commitment > 0 && (
          <p className="text-[11px] text-amber-400">
            Permanencia: {commitment} meses → hasta{' '}
            {preview.data?.commitment_end
              ? preview.data.commitment_end.split('-').reverse().join('/')
              : addMonthsLabel(billingStart, commitment)}
          </p>
        )}
      </div>
    </div>
  )
}
