/**
 * ProrationPage — explica el prorrateo antes de hacerlo: el de un cliente real (con la misma vista
 * previa que usa el cambio de plan) o una simulación libre de cambio de plan o de alta.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Receipt, Search, Loader2, ExternalLink, X } from 'lucide-react'
import api from '@/services/api'
import { apiError, money } from '@/pages/services/format'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { usePlans } from '../usePlans'
import { firstInvoiceProration, parseDate, planChangeProration, toIsoDate } from './proration'

interface ClientItem {
  id: string
  full_name: string
  cedula: string
}

interface PreviewPlan {
  id: string
  name: string
  price: number
}

interface PlanChangePreview {
  old_plan: PreviewPlan | null
  new_plan: PreviewPlan
  is_same_plan: boolean
  days_remaining: number
  days_in_period: number
  period_start: string
  period_end: string
  immediate_adjustment_amount: number
  next_period_amount: number
  /** Lo que paga hoy por su plan (con impuesto y precio pactado, si tiene). */
  old_plan_amount?: number | null
}

const fmtDate = (value: string | Date) =>
  (typeof value === 'string' ? new Date(value) : value).toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric', timeZone: typeof value === 'string' ? undefined : 'UTC' })

function Line({ label, value, strong }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1.5 border-b border-border/30 last:border-0 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? 'text-foreground text-sm' : 'text-xs text-muted-foreground'}>{label}</span>
      <span className="font-mono text-sm text-foreground text-right">{value}</span>
    </div>
  )
}

function Explanation({ amount, daysRemaining, daysInPeriod, oldPrice, newPrice }: {
  amount: number
  daysRemaining: number
  daysInPeriod: number
  oldPrice: number
  newPrice: number
}) {
  const diff = newPrice - oldPrice
  return (
    <div className="rounded-lg bg-secondary/30 p-3 space-y-2">
      <p className="font-mono text-xs text-muted-foreground text-center">(precio nuevo − precio actual) × días que faltan ÷ días del periodo</p>
      <p className="font-mono text-sm text-foreground text-center">
        ({money(newPrice)} − {money(oldPrice)}) × {daysRemaining} ÷ {daysInPeriod} ={' '}
        <span className={`text-lg font-bold ${amount > 0 ? 'text-amber-400' : amount < 0 ? 'text-emerald-400' : 'text-foreground'}`}>{money(amount)}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        {diff > 0
          ? `Sube de plan: si el cambio es inmediato se genera una factura de ajuste por ${money(amount)} por los ${daysRemaining} días que faltan.`
          : diff < 0
            ? `Baja de plan: si el cambio es inmediato queda un crédito a favor del cliente de ${money(Math.abs(amount))}.`
            : 'Mismo precio: no hay ajuste.'}{' '}
        Si se aplica al próximo periodo no hay prorrateo: el cliente paga el plan nuevo completo desde la próxima factura.
      </p>
    </div>
  )
}

function ClientTab() {
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [client, setClient] = useState<ClientItem | null>(null)
  const [planId, setPlanId] = useState('')
  const { data: plans = [] } = usePlans()

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(search.trim()), 300)
    return () => window.clearTimeout(id)
  }, [search])

  const { data: results = [], isFetching: searching } = useQuery({
    queryKey: ['tools-proration-client-search', debounced],
    enabled: !client && debounced.length >= 2,
    queryFn: async (): Promise<ClientItem[]> => (await api.get('/clients', { params: { search: debounced, limit: 8 } })).data.items ?? [],
  })

  const preview = useQuery({
    queryKey: ['tools-proration-preview', client?.id, planId],
    enabled: Boolean(client && planId),
    queryFn: async (): Promise<PlanChangePreview> =>
      (await api.get(`/clients/${client!.id}/plan-change-preview`, { params: { plan_id: planId } })).data,
    retry: 0,
  })
  const p = preview.data

  return (
    <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
      <div className="glass-card p-4 space-y-4 h-fit">
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Cliente</label>
          {client ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-500/40 bg-brand-500/10 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground truncate">{client.full_name}</p>
                <p className="text-[11px] font-mono text-muted-foreground">{client.cedula}</p>
              </div>
              <button type="button" onClick={() => { setClient(null); setPlanId('') }} className="text-muted-foreground hover:text-foreground" aria-label="Cambiar cliente">
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre o cédula" className="input-field pl-8 text-sm" />
              </div>
              {searching && <p className="mt-2 text-xs text-muted-foreground flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Buscando…</p>}
              {results.length > 0 && (
                <div className="mt-2 overflow-hidden rounded-lg border border-border/60">
                  {results.map((c) => (
                    <button key={c.id} type="button" onClick={() => setClient(c)} className="w-full px-3 py-2 text-left hover:bg-secondary/60 border-b border-border/30 last:border-0">
                      <p className="text-sm text-foreground truncate">{c.full_name}</p>
                      <p className="text-[11px] font-mono text-muted-foreground">{c.cedula}</p>
                    </button>
                  ))}
                </div>
              )}
              {!searching && debounced.length >= 2 && results.length === 0 && <p className="mt-2 text-xs text-muted-foreground">Sin resultados.</p>}
            </>
          )}
        </div>
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Plan nuevo</label>
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} disabled={!client} className="input-field text-sm disabled:opacity-50">
            <option value="">— Elegir plan —</option>
            {plans.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
          </select>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Solo calcula: no cambia el plan ni genera facturas. Usa la configuración de facturación del sistema y el precio que paga el cliente hoy (incluye precios pactados).
        </p>
      </div>

      <div className="space-y-4 min-w-0">
        {!client || !planId ? (
          <div className="glass-card p-8 text-center text-sm text-muted-foreground">Elige un cliente y el plan al que se cambiaría.</div>
        ) : preview.isLoading ? (
          <div className="glass-card p-8 text-center text-sm text-muted-foreground flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Calculando…</div>
        ) : preview.isError ? (
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">{apiError(preview.error, 'No se pudo calcular el cambio de plan.')}</p>
        ) : p ? (
          <>
            {p.is_same_plan && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">El cliente ya tiene este plan.</p>
            )}
            {!p.old_plan && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">El cliente no tiene un plan activo: al asignarlo no hay ajuste, se factura el plan nuevo.</p>
            )}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
              <Stat label="Plan actual" value={p.old_plan?.name ?? '—'} hint={p.old_plan_amount != null ? `paga ${money(p.old_plan_amount)}` : undefined} />
              <Stat label="Plan nuevo" value={p.new_plan.name} tone="accent" />
              <Stat label="Ajuste si es inmediato" value={money(p.immediate_adjustment_amount)} hint={p.immediate_adjustment_amount > 0 ? 'cargo adicional' : p.immediate_adjustment_amount < 0 ? 'crédito a favor' : 'sin ajuste'} tone={p.immediate_adjustment_amount > 0 ? 'warn' : p.immediate_adjustment_amount < 0 ? 'good' : 'default'} />
              <Stat label="Mensualidad nueva" value={money(p.next_period_amount)} hint="desde el próximo periodo" />
            </div>
            <div className="glass-card p-4 space-y-3">
              <div>
                <Line label="Periodo vigente" value={`${fmtDate(p.period_start)} → ${fmtDate(p.period_end)}`} />
                <Line label="Días del periodo" value={p.days_in_period} />
                <Line label="Días que faltan" value={p.days_remaining} />
              </div>
              {p.old_plan && (
                <Explanation
                  amount={p.immediate_adjustment_amount}
                  daysRemaining={p.days_remaining}
                  daysInPeriod={p.days_in_period}
                  newPrice={p.next_period_amount}
                  oldPrice={p.old_plan_amount ?? 0}
                />
              )}
              <Link to={`/clients/${client.id}`} className="btn-secondary text-xs px-3 py-1.5 w-fit">
                <ExternalLink className="w-3.5 h-3.5" /> Ir al cliente para cambiar el plan
              </Link>
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}

interface SimState {
  billingDay: number
  changeDate: string
  oldPrice: number
  newPrice: number
  startDate: string
  firstAmount: number
}

function SimulationTab() {
  const today = toIsoDate(new Date())
  const [s, setS] = usePersistentState<SimState>('tools.proration', {
    billingDay: 1, changeDate: today, oldPrice: 20, newPrice: 30, startDate: today, firstAmount: 25,
  })
  const set = <K extends keyof SimState>(key: K, value: SimState[K]) => setS((p) => ({ ...p, [key]: value }))
  const day = Math.min(Math.max(Math.round(s.billingDay) || 1, 1), 31)
  const changeOn = parseDate(s.changeDate)
  const startOn = parseDate(s.startDate)
  const change = changeOn ? planChangeProration(s.oldPrice, s.newPrice, day, changeOn) : null
  const first = startOn ? firstInvoiceProration(s.firstAmount, day, startOn) : null

  return (
    <div className="space-y-4">
      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[200px_1fr] items-end">
        <NumberField label="Día de corte" value={s.billingDay} onChange={(v) => set('billingDay', v)} min={1} step={1} hint="Día del mes en que empieza cada periodo" />
        <p className="text-[11px] text-muted-foreground">
          En Ajustes → Facturación el día de corte puede ser fijo para todos, propio de cada cliente o el día de su alta. Si un mes no tiene ese día (31 en febrero) se usa el último día del mes.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="glass-card p-4 space-y-3">
          <p className="text-sm font-semibold text-foreground">Cambio de plan a mitad de periodo</p>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">Fecha del cambio</label>
              <input type="date" value={s.changeDate} onChange={(e) => set('changeDate', e.target.value)} className="input-field text-sm" />
            </div>
            <NumberField label="Precio actual" value={s.oldPrice} onChange={(v) => set('oldPrice', v)} suffix="$" min={0} step={0.01} />
            <NumberField label="Precio nuevo" value={s.newPrice} onChange={(v) => set('newPrice', v)} suffix="$" min={0} step={0.01} />
          </div>
          {change && (
            <>
              <div>
                <Line label="Periodo" value={`${fmtDate(change.periodStart)} → ${fmtDate(change.periodEnd)}`} />
                <Line label="Días usados / del periodo" value={`${change.daysUsed} / ${change.daysInPeriod}`} />
                <Line label="Días que faltan" value={change.daysRemaining} />
              </div>
              <Explanation amount={change.amount} daysRemaining={change.daysRemaining} daysInPeriod={change.daysInPeriod} oldPrice={s.oldPrice} newPrice={s.newPrice} />
            </>
          )}
        </div>

        <div className="glass-card p-4 space-y-3">
          <p className="text-sm font-semibold text-foreground">Primera factura de un cliente nuevo</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">Inicio de facturación</label>
              <input type="date" value={s.startDate} onChange={(e) => set('startDate', e.target.value)} className="input-field text-sm" />
            </div>
            <NumberField label="Mensualidad" value={s.firstAmount} onChange={(v) => set('firstAmount', v)} suffix="$" min={0} step={0.01} hint="Plan + servicios recurrentes" />
          </div>
          {first && (
            <>
              <div>
                <Line label="Periodo" value={`${fmtDate(first.periodStart)} → ${fmtDate(first.periodEnd)}`} />
                <Line label="Días que paga" value={`${first.daysRemaining} de ${first.daysInPeriod}`} />
                <Line label="Primera factura" value={money(first.amount)} strong />
              </div>
              <p className="text-xs text-muted-foreground">
                {first.prorated
                  ? `Empieza a mitad de periodo: paga ${money(s.firstAmount)} × ${first.daysRemaining} ÷ ${first.daysInPeriod}. La instalación y los servicios no recurrentes se cobran completos.`
                  : 'Empieza justo el día de corte: la primera factura es la mensualidad completa.'}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function ProrationPage() {
  const [tab, setTab] = useState<'client' | 'sim'>('client')
  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Receipt}
        title="Prorrateo y cambio de plan"
        description="Muestra el cálculo que hará el sistema al cambiar de plan a mitad de periodo o al dar de alta un cliente, para explicárselo antes de hacerlo."
      />
      <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-sm">
        {([['client', 'Cliente real'], ['sim', 'Simulación']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)} className={`px-4 py-1.5 ${tab === key ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'client' ? <ClientTab /> : <SimulationTab />}
    </div>
  )
}
