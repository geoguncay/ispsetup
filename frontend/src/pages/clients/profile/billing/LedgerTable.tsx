import { Fragment, useState } from 'react'
import { Ban, ChevronDown, ChevronRight, CreditCard, Download, FileDown, Pencil, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { Section } from '../stats/chartKit'
import { LedgerRowDetail } from './LedgerRowDetail'
import { LEDGER_PAGE_SIZE, fetchAllLedger, useBillingLedger } from './useClientBilling'
import { INVOICE_STATUS, METHOD_LABELS, money } from './types'
import type { LedgerEntry, LedgerFilters, LedgerType } from './types'

export interface LedgerActions {
  onCollect: (entry: LedgerEntry) => void
  onEdit: (entry: LedgerEntry) => void
  onVoidInvoice: (entry: LedgerEntry) => void
  onDeleteInvoice: (entry: LedgerEntry) => void
  onVoidPayment: (entry: LedgerEntry) => void
  onReceipt: (paymentId: string) => void
  receiptLoading: Record<string, boolean>
}

const TYPE_TABS: Array<{ id: LedgerType | 'all'; label: string }> = [
  { id: 'all', label: 'Todo' },
  { id: 'invoice', label: 'Facturas' },
  { id: 'payment', label: 'Pagos' },
  { id: 'credit', label: 'Ajustes' },
]
const TYPE_LABELS: Record<LedgerType, string> = { invoice: 'Factura', payment: 'Pago', credit: 'Ajuste' }
const STATUS_OPTIONS = [
  ['', 'Todos los estados'], ['pending', 'Pendiente'], ['partial', 'Parcial'], ['overdue', 'Vencida'],
  ['paid', 'Pagada'], ['completed', 'Pago aplicado'], ['cancelled', 'Anulado'],
]
const UNPAID = ['pending', 'partial', 'overdue']

const EMPTY_FILTERS: LedgerFilters = { type: 'all', status: '', dateFrom: '', dateTo: '', q: '', page: 1 }

const iconButton = 'p-1.5 rounded border transition-all disabled:opacity-50'
const neutral = `${iconButton} border-border bg-secondary text-muted-foreground hover:text-foreground`

function csvCell(v: unknown) {
  const s = String(v ?? '')
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Estado de cuenta del cliente: filtros, movimientos con saldo corrido, detalle por fila y acciones. */
export function LedgerTable({ clientId, clientName, actions }: { clientId: string | undefined; clientName: string; actions: LedgerActions }) {
  const dateFormat = useDateFormat()
  const [filters, setFilters] = useState<LedgerFilters>(EMPTY_FILTERS)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const { data, isLoading, isFetching } = useBillingLedger(clientId, filters)

  const update = (patch: Partial<LedgerFilters>) => setFilters((f) => ({ ...f, ...patch, page: patch.page ?? 1 }))
  const pages = data ? Math.max(Math.ceil(data.total / LEDGER_PAGE_SIZE), 1) : 1
  const filtered = filters.type !== 'all' || filters.status || filters.q || filters.dateFrom || filters.dateTo

  const exportCsv = async () => {
    if (!clientId) return
    setExporting(true)
    try {
      const all = await fetchAllLedger(clientId, filters)
      const header = ['Fecha', 'Tipo', 'Documento', 'Concepto', 'Cargo', 'Abono', 'Saldo', 'Estado', 'Cuenta en saldo']
      const lines = all.entries.map((e) => [
        formatDate(e.date, dateFormat), TYPE_LABELS[e.type], e.document, e.description,
        e.charge ? e.charge.toFixed(2) : '', e.credit ? e.credit.toFixed(2) : '', e.balance_after.toFixed(2),
        INVOICE_STATUS[e.status ?? '']?.label ?? e.status ?? '', e.affects_balance ? 'Sí' : 'No',
      ].map(csvCell).join(','))
      const blob = new Blob([`\uFEFF${[header.join(','), ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `estado_cuenta_${clientName.replace(/\s+/g, '_').toLowerCase()}.csv`
      link.click()
      URL.revokeObjectURL(url)
    } finally {
      setExporting(false)
    }
  }

  return (
    <Section
      title="Estado de cuenta"
      subtitle="Facturas como cargos; pagos y ajustes a favor como abonos. Lo anulado se muestra tachado y no mueve el saldo."
      actions={
        <button onClick={exportCsv} disabled={exporting || !data?.total} className="btn-secondary text-xs py-1.5 px-3 h-auto flex items-center gap-1.5 disabled:opacity-50">
          {exporting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />} Exportar CSV
        </button>
      }
    >
      {/* Filtros en una fila */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex rounded-lg border border-border p-0.5" role="tablist" aria-label="Tipo de movimiento">
          {TYPE_TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={filters.type === t.id}
              onClick={() => update({ type: t.id })}
              className={`rounded-md px-2.5 py-1 font-semibold transition-all ${filters.type === t.id ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <select value={filters.status} onChange={(e) => update({ status: e.target.value })} className="input-field h-8 w-auto py-0 text-xs" aria-label="Estado">
          {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label className="flex items-center gap-1 text-muted-foreground">
          Desde <input type="date" value={filters.dateFrom} onChange={(e) => update({ dateFrom: e.target.value })} className="input-field h-8 w-auto py-0 text-xs" />
        </label>
        <label className="flex items-center gap-1 text-muted-foreground">
          Hasta <input type="date" value={filters.dateTo} onChange={(e) => update({ dateTo: e.target.value })} className="input-field h-8 w-auto py-0 text-xs" />
        </label>
        <form onSubmit={(e) => { e.preventDefault(); update({ q: search }) }} className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => update({ q: search })} placeholder="Buscar periodo, recibo…" className="input-field h-8 w-48 py-0 pl-7 text-xs" />
        </form>
        {filtered && (
          <button onClick={() => { setFilters(EMPTY_FILTERS); setSearch('') }} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            Limpiar
          </button>
        )}
        {isFetching && !isLoading && <RefreshCw className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </div>

      {isLoading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"><RefreshCw className="h-4 w-4 animate-spin text-primary" /> Cargando movimientos…</p>
      ) : !data?.entries.length ? (
        <p className="py-8 text-center text-xs text-muted-foreground">{filtered ? 'Ningún movimiento cumple los filtros.' : 'El cliente aún no tiene facturas ni pagos.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table text-xs">
            <thead>
              <tr>
                <th className="w-6" />
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Documento / concepto</th>
                <th className="text-right">Cargo</th>
                <th className="text-right">Abono</th>
                <th className="text-right">Saldo</th>
                <th>Estado</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filters.dateFrom && (
                <tr className="text-muted-foreground">
                  <td />
                  <td colSpan={5}>Saldo anterior al {formatDate(filters.dateFrom, dateFormat)}</td>
                  <td className="text-right font-mono">{money(data.opening_balance)}</td>
                  <td colSpan={2} />
                </tr>
              )}
              {data.entries.map((e) => {
                const open = expanded === e.id
                const status = INVOICE_STATUS[e.status ?? '']
                const strike = e.affects_balance ? '' : 'line-through opacity-60'
                return (
                  <Fragment key={e.id}>
                    <tr className="cursor-pointer hover:bg-secondary/20" onClick={() => setExpanded(open ? null : e.id)}>
                      <td className="text-muted-foreground">{open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</td>
                      <td className="whitespace-nowrap font-mono text-muted-foreground">{formatDate(e.date, dateFormat)}</td>
                      <td>{TYPE_LABELS[e.type]}</td>
                      <td className={strike}>
                        <span className="font-semibold text-foreground">{e.document}</span>
                        <span className="block max-w-[260px] truncate text-[10px] text-muted-foreground" title={e.description}>
                          {e.type === 'payment' && e.detail.method ? `${METHOD_LABELS[e.detail.method] ?? e.detail.method} · ` : ''}{e.description}
                        </span>
                      </td>
                      <td className={`text-right font-mono ${strike}`}>{e.charge ? money(e.charge) : ''}</td>
                      <td className={`text-right font-mono ${strike}`}>{e.credit ? money(e.credit) : ''}</td>
                      <td className="text-right font-mono font-semibold text-foreground">{money(e.balance_after)}</td>
                      <td>
                        {status && (
                          <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold uppercase ${status.className}`}>{status.label}</span>
                        )}
                        {e.type === 'invoice' && e.detail.amount_paid > 0 && UNPAID.includes(e.status ?? '') && (
                          <span className="block text-[9px] text-amber-400">Saldo {money(e.detail.balance_due)}</span>
                        )}
                      </td>
                      <td className="text-right" onClick={(ev) => ev.stopPropagation()}>
                        <RowActions entry={e} actions={actions} />
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={9} className="p-0"><LedgerRowDetail clientId={clientId} entry={e} /></td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td />
                <td colSpan={3} className="text-muted-foreground">{filtered ? 'Totales del filtro' : 'Totales'} · {data.total} movimiento{data.total === 1 ? '' : 's'}</td>
                <td className="text-right font-mono">{money(data.totals.charges)}</td>
                <td className="text-right font-mono">{money(data.totals.credits)}</td>
                <td className="text-right font-mono text-foreground" title="Saldo de la cuenta al final del rango">{money(data.closing_balance)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          <button disabled={filters.page <= 1} onClick={() => update({ page: filters.page - 1 })} className="btn-secondary h-auto px-2.5 py-1 text-xs disabled:opacity-40">Anterior</button>
          <span>Página {filters.page} de {pages}</span>
          <button disabled={filters.page >= pages} onClick={() => update({ page: filters.page + 1 })} className="btn-secondary h-auto px-2.5 py-1 text-xs disabled:opacity-40">Siguiente</button>
        </div>
      )}
    </Section>
  )
}

function RowActions({ entry: e, actions: a }: { entry: LedgerEntry; actions: LedgerActions }) {
  const receipt = (paymentId: string) => (
    <button key="receipt" title="Descargar recibo PDF" disabled={a.receiptLoading[paymentId]} onClick={() => a.onReceipt(paymentId)} className={`${iconButton} border-primary/30 bg-primary/15 text-primary hover:bg-primary/25`}>
      {a.receiptLoading[paymentId] ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
    </button>
  )
  const buttons = []
  if (e.type === 'invoice' && UNPAID.includes(e.status ?? '')) {
    buttons.push(
      <button key="collect" onClick={() => a.onCollect(e)} className="flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-700">
        <CreditCard className="h-3 w-3" /> Cobrar
      </button>,
      <button key="edit" title="Editar factura" onClick={() => a.onEdit(e)} className={neutral}><Pencil className="h-3 w-3" /></button>,
    )
    buttons.push(e.detail.amount_paid > 0
      ? <button key="void" title="Anular factura" onClick={() => a.onVoidInvoice(e)} className={neutral}><Ban className="h-3 w-3" /></button>
      : <button key="delete" title="Eliminar factura" onClick={() => a.onDeleteInvoice(e)} className={`${iconButton} border-rose-500/25 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20`}><Trash2 className="h-3 w-3" /></button>)
  } else if (e.type === 'invoice' && e.status === 'paid') {
    if (e.detail.payments?.[0]) buttons.push(receipt(e.detail.payments[0].payment_id))
    buttons.push(<button key="void" title="Anular factura" onClick={() => a.onVoidInvoice(e)} className={neutral}><Ban className="h-3 w-3" /></button>)
  } else if (e.type === 'payment' && e.status !== 'cancelled' && e.payment_id) {
    buttons.push(
      receipt(e.payment_id),
      <button key="void" title="Anular pago" onClick={() => a.onVoidPayment(e)} className={neutral}><Ban className="h-3 w-3" /></button>,
    )
  }
  return buttons.length ? <div className="flex justify-end gap-1.5">{buttons}</div> : <span className="text-muted-foreground">—</span>
}
