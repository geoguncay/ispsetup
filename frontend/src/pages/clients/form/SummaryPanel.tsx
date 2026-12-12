import type { ReactNode } from 'react'
import type { ClientFormCtx } from './useClientForm'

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
    </div>
  )
}
