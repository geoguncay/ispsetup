import type { ReactNode } from 'react'
import type { ClientFormCtx } from './useClientForm'
import { describePromotion } from './signupTerms'
import type { BillingPreview, PromotionOption } from './signupTerms'

const MEDIUM_LABELS: Record<string, string> = { radio: 'Radioenlace', fiber: 'Fibra óptica (GPON)' }

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 border-b border-border/20 text-xs">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="text-right font-semibold text-foreground min-w-0 break-words">{children}</span>
    </div>
  )
}

/** Resumen del registro: se va llenando a medida que se completan los pasos. */
export function SummaryPanel({ ctx }: { ctx: ClientFormCtx }) {
  const {
    watch, watchCedula, routers, accessPoints, plans, selectedPlanId, selectedCustomServiceIds, selectedInventoryItems,
    activePlanPrice, recurringCustomServicesPrice, getSimulation,
  } = ctx

  // Las filas sugeridas del kit sin artículo elegido no cuentan.
  const equipment = selectedInventoryItems.filter((item) => item.inventory_item_id)
  const name = `${watch('last_name') ?? ''} ${watch('first_name') ?? ''}`.trim()
  const medium = watch('medium')
  const router = routers.find((r) => r.id === watch('router_id'))
  const ap = accessPoints.find((a) => a.id === watch('access_point_id'))
  const accessMethod = watch('access_method')
  const plan = plans.find((p) => p.id === selectedPlanId)
  const monthly = Number(activePlanPrice || 0) + recurringCustomServicesPrice

  let firstInvoiceAmount: number | null = null
  if (selectedPlanId) {
    try {
      firstInvoiceAmount = getSimulation().firstInvoice.monto
    } catch {
      firstInvoiceAmount = null
    }
  }

  const empty = <span className="text-muted-foreground font-normal">—</span>
  const preview = ctx.signup.preview.data

  return (
    <div className="space-y-5">
      <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider">Resumen</h3>

      <section>
        <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Cliente</h4>
        <Row label="Nombre">{name || empty}</Row>
        <Row label="Identificación"><span className="font-mono">{watchCedula || empty}</span></Row>
      </section>

      <section>
        <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Conexión</h4>
        <Row label="Medio">{MEDIUM_LABELS[medium] ?? empty}</Row>
        <Row label="Router">{router?.name ?? empty}</Row>
        {medium === 'radio' && <Row label="Punto de acceso">{ap?.name ?? empty}</Row>}
        <Row label={accessMethod === 'pppoe' ? 'Usuario PPPoE' : 'IP'}>
          <span className="font-mono">{(accessMethod === 'pppoe' ? watch('ppp_username') : watch('ip')) || empty}</span>
        </Row>
      </section>

      <section>
        <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Equipos</h4>
        {equipment.length === 0 ? (
          <p className="text-xs text-muted-foreground py-1.5">Sin equipos asignados.</p>
        ) : (
          equipment.map((item, i) => (
            <Row key={i} label={`${item.quantity}×`}>{item.item_name}</Row>
          ))
        )}
      </section>

      {!ctx.isEdit && plan && preview ? (
        <PreviewSection preview={preview} planPrice={Number(plan.price)} loading={ctx.signup.preview.isFetching} />
      ) : (
      <section>
        <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Plan y facturación</h4>
        <Row label="Plan">
          {plan ? `${plan.name} · $${Number(plan.price).toFixed(2)}` : empty}
        </Row>
        <Row label="Servicios extra">{selectedCustomServiceIds.length || empty}</Row>
        <Row label="Total mensual"><span className="font-mono text-brand-400">${monthly.toFixed(2)}</span></Row>
        <Row label="Primera factura">
          {firstInvoiceAmount === null ? empty : <span className="font-mono">${firstInvoiceAmount.toFixed(2)}</span>}
        </Row>
      </section>
      )}
      {!ctx.isEdit && ctx.signup.preview.isError && (
        <p className="text-[11px] text-destructive">{previewError(ctx.signup.preview.error)}</p>
      )}
    </div>
  )
}

const usd = (n: number) => `$${Number(n).toFixed(2)}`
const dmy = (iso: string) => iso.split('-').reverse().join('/')

function previewError(err: unknown): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : 'No se pudo calcular la facturación.'
}

/** Plan y facturación con el cálculo del servidor (el mismo de la factura real). */
function PreviewSection({ preview, planPrice, loading }: { preview: BillingPreview; planPrice: number; loading: boolean }) {
  const { discount, installation } = preview
  const hasDiscount = preview.monthly_with_discounts + 0.005 < preview.monthly_regular
  const first = preview.first_invoice
  return (
    <section className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
      <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Plan y facturación</h4>
      <Row label={preview.plan_name}><span className="font-mono">{usd(planPrice)} / mes</span></Row>
      {discount && (
        <Row label={discount.name}>
          <span className="font-mono text-emerald-400">
            {describePromotion({ discount_type: discount.discount_type as PromotionOption['discount_type'], value: discount.value, duration_months: discount.cycles_total })}
          </span>
        </Row>
      )}
      <Row label={hasDiscount ? 'Mensualidad con promoción' : 'Total mensual'}>
        <span className="font-mono text-brand-400">{usd(preview.monthly_with_discounts)}</span>
        {hasDiscount && <span className="block text-[10px] font-normal text-muted-foreground">luego {usd(preview.monthly_regular)}</span>}
      </Row>
      {installation && (
        <Row label={installation.name}>
          {installation.mode === 'free_commitment'
            ? <>Gratis <span className="font-normal text-muted-foreground">(ref. {usd(installation.list_price)})</span></>
            : <span className="font-mono">{usd(installation.charged_amount)}{installation.charge_mode === 'separate_invoice' ? ' · aparte' : ''}</span>}
        </Row>
      )}
      {preview.commitment_end && (
        <Row label="Permanencia">{preview.commitment_months} m · hasta {dmy(preview.commitment_end)}</Row>
      )}
      <Row label={`Primera factura (${first.period})`}><span className="font-mono">{usd(first.amount)}</span></Row>
      <ul className="space-y-0.5 py-1 text-[11px] text-muted-foreground">
        {first.items.map((item, i) => (
          <li key={i} className="flex justify-between gap-2">
            <span className="min-w-0 truncate">
              {item.description}
              {item.discount_amount > 0 && <span className="text-emerald-400"> · −{usd(item.discount_amount)}</span>}
            </span>
            <span className="font-mono">{usd(item.amount)}</span>
          </li>
        ))}
      </ul>
      {preview.separate_invoice && (
        <Row label="Factura de instalación"><span className="font-mono">{usd(preview.separate_invoice.amount)}</span></Row>
      )}
      <Row label={`Siguiente (${preview.next_invoice.period})`}><span className="font-mono">{usd(preview.next_invoice.amount)}</span></Row>
    </section>
  )
}
