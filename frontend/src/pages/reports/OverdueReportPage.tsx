import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  Receipt, Users, AlertTriangle, Loader2, TrendingUp, Clock, Handshake,
  Search, RotateCcw, Copy, ExternalLink, MessageCircle,
} from 'lucide-react'
import api from '@/services/api'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import {
  ExportButtons,
  KpiCard,
  ReportHeader,
  formatMoney,
  useReportCatalogs,
} from '@/pages/reports/shared'
import type { OverdueReport } from '@/pages/reports/shared'

const AGING_STYLES: Record<string, { border: string; bar: string; text: string }> = {
  '1_30': { border: 'border-amber-500/30', bar: 'bg-amber-400', text: 'text-amber-400' },
  '31_60': { border: 'border-orange-500/30', bar: 'bg-orange-400', text: 'text-orange-400' },
  '61_90': { border: 'border-rose-500/30', bar: 'bg-rose-400', text: 'text-rose-400' },
  '90_plus': { border: 'border-red-500/40', bar: 'bg-red-500', text: 'text-red-400' },
}

function buildWhatsAppUrl(phone: string, clientName: string, amount: number): string {
  const digits = phone.replace(/\D/g, '')
  const normalized = digits.startsWith('0') && digits.length === 10 ? `593${digits.slice(1)}` : digits
  const text = encodeURIComponent(
    `Hola ${clientName}, le recordamos que mantiene un saldo pendiente de ${formatMoney(amount)} por su servicio de internet.`
  )
  return `https://wa.me/${normalized}?text=${text}`
}

function PromiseBadge({ status, date }: { status: 'active' | 'broken' | null; date: string | null }) {
  if (!status) return <span className="text-muted-foreground text-xs">—</span>
  if (status === 'active') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/30">
        Promesa {date}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-300 border border-red-500/30">
      Incumplida {date}
    </span>
  )
}

function StatusBadge({ active }: { active: boolean }) {
  return active ? (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
      Activo
    </span>
  ) : (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400">
      Suspendido
    </span>
  )
}

export function OverdueReportPage() {
  const [viewMode, setViewMode] = useState<'client' | 'invoice'>('client')
  const [sortBy, setSortBy] = useState<'amount' | 'days' | 'due_date'>('amount')
  const [search, setSearch] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [agingBucket, setAgingBucket] = useState('')
  const [clientStatus, setClientStatus] = useState('')
  const [promiseFilter, setPromiseFilter] = useState<'' | 'true' | 'false'>('')

  const { toasts, addToast, removeToast } = useToast()
  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const params = useMemo(() => {
    const p: Record<string, string> = {}
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (agingBucket) p.aging_bucket = agingBucket
    if (clientStatus) p.client_status = clientStatus
    if (promiseFilter) p.has_promise = promiseFilter
    if (search.trim()) p.search = search.trim()
    return p
  }, [siteId, routerId, planId, agingBucket, clientStatus, promiseFilter, search])

  const hasFilters = Boolean(
    siteId || routerId || planId || agingBucket || clientStatus || promiseFilter || search.trim()
  )

  const { data, isLoading } = useQuery<OverdueReport>({
    queryKey: ['reports-overdue', params],
    queryFn: async () => (await api.get('/reports/overdue', { params })).data,
  })

  const sortedClients = useMemo(() => {
    if (!data) return []
    const list = [...data.by_client]
    if (sortBy === 'days') list.sort((a, b) => b.max_days_overdue - a.max_days_overdue)
    else if (sortBy === 'due_date') list.sort((a, b) => a.oldest_due_date.localeCompare(b.oldest_due_date))
    else list.sort((a, b) => b.total_amount - a.total_amount)
    return list
  }, [data, sortBy])

  const sortedInvoices = useMemo(() => {
    if (!data) return []
    const list = [...data.items]
    if (sortBy === 'days') list.sort((a, b) => b.days_overdue - a.days_overdue)
    else if (sortBy === 'due_date') list.sort((a, b) => a.due_date.localeCompare(b.due_date))
    else list.sort((a, b) => b.amount - a.amount)
    return list
  }, [data, sortBy])

  const copyPhone = async (phone: string) => {
    try {
      await navigator.clipboard.writeText(phone)
      addToast(`Teléfono ${phone} copiado`, 'success', 2500)
    } catch {
      addToast('No se pudo copiar el teléfono', 'error', 3000)
    }
  }

  const clearFilters = () => {
    setSearch('')
    setSiteId('')
    setRouterId('')
    setPlanId('')
    setAgingBucket('')
    setClientStatus('')
    setPromiseFilter('')
  }

  const periodLabel = data
    ? `Corte al ${new Date(data.generated_at).toLocaleString('es-EC', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`
    : undefined

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Reporte de Mora"
        description="Cartera vencida, antigüedad por tramos (Aging), promesas de pago y gestión directa de cobranza."
        icon={AlertTriangle}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="overdue" params={params} />}
      />

      {/* Filtros */}
      <div className="glass-card p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Buscar</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Nombre, cédula o teléfono..."
                className="input-field !py-1.5 !pl-8 text-xs w-full"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Sitio</label>
            <select
              value={siteId}
              onChange={(e) => { setSiteId(e.target.value); setRouterId('') }}
              className="input-field !py-1.5 text-xs max-w-[150px]"
            >
              <option value="">Todos</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Router</label>
            <select
              value={routerId}
              onChange={(e) => setRouterId(e.target.value)}
              className="input-field !py-1.5 text-xs max-w-[150px]"
            >
              <option value="">Todos</option>
              {filteredRouters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Plan</label>
            <select
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              className="input-field !py-1.5 text-xs max-w-[150px]"
            >
              <option value="">Todos</option>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Estado</label>
            <select
              value={clientStatus}
              onChange={(e) => setClientStatus(e.target.value)}
              className="input-field !py-1.5 text-xs"
            >
              <option value="">Todos</option>
              <option value="active">Activos</option>
              <option value="suspended">Suspendidos</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Promesa</label>
            <select
              value={promiseFilter}
              onChange={(e) => setPromiseFilter(e.target.value as '' | 'true' | 'false')}
              className="input-field !py-1.5 text-xs"
            >
              <option value="">Todas</option>
              <option value="true">Con promesa activa</option>
              <option value="false">Sin promesa activa</option>
            </select>
          </div>

          {hasFilters && (
            <button type="button" onClick={clearFilters} className="btn-secondary !py-1.5 !px-2.5 text-xs">
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Limpiar</span>
            </button>
          )}
        </div>
      </div>

      {isLoading || !data ? (
        <div className="glass-card p-12 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
            <KpiCard
              label="Monto en mora"
              value={formatMoney(data.total_amount)}
              icon={TrendingUp}
              accent="text-red-400"
              sublabel={`${data.total_invoices} facturas vencidas`}
            />
            <KpiCard
              label="Clientes morosos"
              value={data.total_clients.toLocaleString('es-EC')}
              icon={Users}
              accent="text-red-400"
              sublabel={`${data.overdue_rate_pct.toFixed(1)}% de la base`}
            />
            <KpiCard
              label="Mora promedio"
              value={`${data.avg_days_overdue.toFixed(1)} d`}
              icon={Clock}
              accent="text-amber-400"
              sublabel={`${data.active_clients_count} activos · ${data.suspended_clients_count} susp.`}
            />
            <KpiCard
              label="Con promesa"
              value={String(data.promised_clients_count)}
              icon={Handshake}
              accent="text-sky-400"
              sublabel="Promesas de pago activas"
            />
            <KpiCard
              label="Monto prometido"
              value={formatMoney(data.promised_amount)}
              icon={Receipt}
              accent="text-emerald-400"
              sublabel={data.total_amount > 0
                ? `${((data.promised_amount / data.total_amount) * 100).toFixed(1)}% de la mora`
                : 'Sin mora'}
            />
          </div>

          {/* Aging — Antigüedad de cartera (clicable para filtrar) */}
          <div className="glass-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Antigüedad de cartera (Aging)</h3>
                <p className="text-[11px] text-muted-foreground">
                  Haz clic en un tramo para filtrar la lista por antigüedad de vencimiento.
                </p>
              </div>
              {agingBucket && (
                <button
                  type="button"
                  onClick={() => setAgingBucket('')}
                  className="text-xs text-brand-400 hover:underline"
                >
                  Mostrar todos los tramos
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {data.aging.map((a) => {
                const st = AGING_STYLES[a.bucket] ?? AGING_STYLES['1_30']
                const selected = agingBucket === a.bucket
                return (
                  <button
                    key={a.bucket}
                    type="button"
                    onClick={() => setAgingBucket(selected ? '' : a.bucket)}
                    className={`text-left p-3 rounded-xl border transition-all ${
                      selected
                        ? `${st.border} bg-secondary/50 ring-1 ring-brand-400/50`
                        : 'border-border/50 bg-secondary/15 hover:bg-secondary/30'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-foreground">{a.label}</span>
                      <span className={`font-mono font-semibold ${st.text}`}>{a.share_pct.toFixed(1)}%</span>
                    </div>
                    <div className={`text-lg font-bold font-mono mt-1 ${st.text}`}>
                      {formatMoney(a.amount)}
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-0.5">
                      {a.clients_count} clientes · {a.invoices_count} facturas
                    </div>
                    <div className="w-full h-1.5 bg-secondary/50 rounded-full overflow-hidden mt-2">
                      <div className={`h-full rounded-full ${st.bar}`} style={{ width: `${Math.min(100, a.share_pct)}%` }} />
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Controles de vista y tabla */}
          <div className="glass-card overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 border-b border-border/50">
              <div className="flex items-center gap-1 bg-secondary/30 p-0.5 rounded-lg border border-border/50 self-start">
                <button
                  type="button"
                  onClick={() => setViewMode('client')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                    viewMode === 'client' ? 'bg-brand-500/20 text-brand-300' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Por cliente ({data.by_client.length})
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('invoice')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                    viewMode === 'invoice' ? 'bg-brand-500/20 text-brand-300' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Por factura ({data.items.length})
                </button>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">Ordenar por:</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                  className="input-field !py-1 text-xs"
                >
                  <option value="amount">Mayor deuda</option>
                  <option value="days">Más días de mora</option>
                  <option value="due_date">Vencimiento más antiguo</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              {viewMode === 'client' ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Cliente</th>
                      <th className="px-4 py-2">Estado</th>
                      <th className="px-4 py-2 hidden md:table-cell">Plan / Sitio</th>
                      <th className="px-4 py-2 text-right">Facturas</th>
                      <th className="px-4 py-2 text-right">Mora máx.</th>
                      <th className="px-4 py-2">Promesa</th>
                      <th className="px-4 py-2 text-right">Total deuda</th>
                      <th className="px-4 py-2 text-right">Contacto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedClients.map((c) => (
                      <tr key={c.client_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                        <td className="px-4 py-2">
                          <Link
                            to={`/clients/${c.client_id}`}
                            className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                          >
                            <span>{c.client_name}</span>
                            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </Link>
                          {c.cedula && <div className="text-[11px] text-muted-foreground font-mono">{c.cedula}</div>}
                        </td>
                        <td className="px-4 py-2"><StatusBadge active={c.client_active} /></td>
                        <td className="px-4 py-2 hidden md:table-cell">
                          <div className="text-xs text-foreground">{c.plan_name ?? '—'}</div>
                          <div className="text-[11px] text-muted-foreground">{c.site_name ?? c.router_name ?? '—'}</div>
                        </td>
                        <td className="px-4 py-2 text-right font-mono">{c.invoices_count}</td>
                        <td className="px-4 py-2 text-right text-red-400 font-semibold font-mono">{c.max_days_overdue} d</td>
                        <td className="px-4 py-2"><PromiseBadge status={c.promise_status} date={c.promise_date} /></td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-red-400">{formatMoney(c.total_amount)}</td>
                        <td className="px-4 py-2 text-right">
                          {c.phone ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => copyPhone(c.phone!)}
                                className="p-1.5 rounded-lg hover:bg-secondary/50 text-muted-foreground hover:text-foreground transition-colors"
                                title={`Copiar ${c.phone}`}
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              <a
                                href={buildWhatsAppUrl(c.phone, c.client_name, c.total_amount)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 rounded-lg hover:bg-emerald-500/15 text-emerald-400 transition-colors"
                                title={`Enviar WhatsApp a ${c.phone}`}
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {sortedClients.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-muted-foreground text-xs">
                          Sin clientes en mora con los filtros aplicados.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Cliente</th>
                      <th className="px-4 py-2">Estado</th>
                      <th className="px-4 py-2 hidden md:table-cell">Plan</th>
                      <th className="px-4 py-2">Período</th>
                      <th className="px-4 py-2">Vencimiento</th>
                      <th className="px-4 py-2 text-right">Días mora</th>
                      <th className="px-4 py-2">Promesa</th>
                      <th className="px-4 py-2 text-right">Saldo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedInvoices.map((i) => (
                      <tr key={i.invoice_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                        <td className="px-4 py-2">
                          <Link
                            to={`/clients/${i.client_id}`}
                            className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                          >
                            <span>{i.client_name}</span>
                            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </Link>
                        </td>
                        <td className="px-4 py-2"><StatusBadge active={i.client_active} /></td>
                        <td className="px-4 py-2 text-muted-foreground hidden md:table-cell">{i.plan_name ?? '—'}</td>
                        <td className="px-4 py-2 font-mono text-xs">{i.period}</td>
                        <td className="px-4 py-2 text-xs">{new Date(i.due_date).toLocaleDateString('es-EC')}</td>
                        <td className="px-4 py-2 text-right text-red-400 font-semibold font-mono">{i.days_overdue} d</td>
                        <td className="px-4 py-2"><PromiseBadge status={i.promise_status} date={i.promise_date} /></td>
                        <td className="px-4 py-2 text-right font-mono font-semibold">{formatMoney(i.amount)}</td>
                      </tr>
                    ))}
                    {sortedInvoices.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-muted-foreground text-xs">
                          Sin facturas en mora con los filtros aplicados.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  )
}
