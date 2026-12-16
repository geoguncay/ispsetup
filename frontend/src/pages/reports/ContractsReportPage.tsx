/**
 * Reporte de contratos (Fase 6): bajas del periodo con el cargo por cancelación cobrado y exonerado,
 * permanencias por vencer y promociones que terminan.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { BadgePercent, FileSignature, FileSpreadsheet, Loader2, UserX } from 'lucide-react'
import api from '@/services/api'
import { KpiCard, ReportHeader, formatMoney } from '@/pages/reports/shared'

interface ContractsReport {
  date_from: string
  date_to: string
  horizon_days: number
  terminations_count: number
  fees_calculated: number
  fees_charged: number
  fees_waived: number
  by_reason: { reason: string; label: string; count: number }[]
  terminations: {
    client_id: string; client_name: string; cedula: string; terminated_at: string; reason_label: string
    months_remaining: number; fee_calculated: number; fee_charged: number; fee_waived: number
    fee_reason: string | null; open_balance: number; created_by_name: string | null
  }[]
  commitments_ending: {
    client_id: string; client_name: string; cedula: string; end: string; days_left: number; fee_today: number; benefits: string
  }[]
  promotions_ending: {
    client_id: string; client_name: string; cedula: string; name: string; cycles_applied: number
    cycles_total: number | null; cycles_left: number | null; end_date: string | null
  }[]
}

const dmy = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '—')
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function ContractsReportPage() {
  const now = new Date()
  const [dateFrom, setDateFrom] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)))
  const [dateTo, setDateTo] = useState(iso(now))
  const [horizon, setHorizon] = useState(60)
  const [downloading, setDownloading] = useState(false)
  const params = { date_from: dateFrom, date_to: dateTo, horizon_days: horizon }

  const report = useQuery<ContractsReport>({
    queryKey: ['report-contracts', params],
    queryFn: async () => (await api.get('/reports/contracts', { params })).data,
  })

  const download = async () => {
    setDownloading(true)
    try {
      const { data } = await api.get('/reports/contracts/excel', { params, responseType: 'blob' })
      const url = URL.createObjectURL(data)
      const a = document.createElement('a')
      a.href = url
      a.download = `reporte_contratos_${dateFrom}_${dateTo}.xlsx`
      a.click()
      URL.revokeObjectURL(url)
    } finally {
      setDownloading(false)
    }
  }

  const r = report.data
  return (
    <div className="space-y-6">
      <ReportHeader
        title="Contratos"
        description="Bajas, cargos por cancelación, permanencias por vencer y promociones que terminan."
        icon={FileSignature}
        periodLabel={`${dmy(dateFrom)} – ${dmy(dateTo)}`}
        actions={(
          <button type="button" onClick={download} disabled={downloading || !r} className="btn-secondary text-xs">
            {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />} Excel
          </button>
        )}
      />

      <div className="glass-card flex flex-wrap items-end gap-3 p-4 text-xs">
        <label className="space-y-1">
          <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Bajas desde</span>
          <input type="date" className="input-field" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Hasta</span>
          <input type="date" className="input-field" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="block font-semibold uppercase tracking-wider text-muted-foreground">Vencen en los próximos</span>
          <select className="input-field" value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
            {[30, 60, 90, 180].map((d) => <option key={d} value={d}>{d} días</option>)}
          </select>
        </label>
      </div>

      {report.isLoading ? (
        <div className="glass-card flex items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
        </div>
      ) : report.isError || !r ? (
        <div className="glass-card p-5 text-sm text-rose-400">No se pudo cargar el reporte.</div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Bajas" value={String(r.terminations_count)} icon={UserX}
              sublabel={r.by_reason.map((b) => `${b.label}: ${b.count}`).join(' · ') || 'Sin bajas'} />
            <KpiCard label="Cargos calculados" value={formatMoney(r.fees_calculated)} icon={FileSignature} />
            <KpiCard label="Cargos cobrados" value={formatMoney(r.fees_charged)} icon={FileSignature} accent="text-emerald-400" />
            <KpiCard label="Exonerados" value={formatMoney(r.fees_waived)} icon={FileSignature} accent="text-amber-400" />
          </div>

          <Table
            title="Bajas del periodo"
            empty="No hubo bajas en el periodo."
            headers={['Fecha', 'Cliente', 'Motivo', 'Meses rest.', 'Calculado', 'Cobrado', 'Exonerado', 'Deuda', 'Registró']}
            rows={r.terminations.map((t) => [
              dmy(t.terminated_at), <ClientLink key="c" id={t.client_id} name={t.client_name} cedula={t.cedula} />, t.reason_label,
              t.months_remaining || '—', formatMoney(t.fee_calculated), formatMoney(t.fee_charged),
              t.fee_waived > 0 ? <span key="w" title={t.fee_reason ?? ''} className="text-amber-400">{formatMoney(t.fee_waived)}</span> : '—',
              formatMoney(t.open_balance), t.created_by_name ?? '—',
            ])}
          />
          <Table
            title={`Permanencias que vencen en ${r.horizon_days} días`}
            empty="Ninguna permanencia vence en ese plazo."
            headers={['Cliente', 'Termina', 'Días', 'Cargo hoy', 'Beneficios']}
            rows={r.commitments_ending.map((c) => [
              <ClientLink key="c" id={c.client_id} name={c.client_name} cedula={c.cedula} />, dmy(c.end), c.days_left,
              formatMoney(c.fee_today), c.benefits,
            ])}
          />
          <Table
            title="Promociones que terminan"
            icon={<BadgePercent className="h-4 w-4 text-emerald-400" />}
            empty="Ninguna promoción termina pronto."
            headers={['Cliente', 'Promoción', 'Ciclos', 'Vence']}
            rows={r.promotions_ending.map((p) => [
              <ClientLink key="c" id={p.client_id} name={p.client_name} cedula={p.cedula} />, p.name,
              p.cycles_total ? `${p.cycles_applied}/${p.cycles_total}${p.cycles_left === 1 ? ' · última factura' : ''}` : p.cycles_applied,
              dmy(p.end_date),
            ])}
          />
        </>
      )}
    </div>
  )
}

function ClientLink({ id, name, cedula }: { id: string; name: string; cedula: string }) {
  return (
    <Link to={`/clients/${id}`} className="hover:text-brand-400">
      <span className="font-medium text-foreground">{name}</span>
      <span className="block text-[11px] text-muted-foreground">{cedula}</span>
    </Link>
  )
}

function Table({ title, icon, empty, headers, rows }: {
  title: string; icon?: React.ReactNode; empty: string; headers: string[]; rows: React.ReactNode[][]
}) {
  return (
    <div className="glass-card p-5">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">{icon}{title}</h3>
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border/40 text-left text-muted-foreground">
                {headers.map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b border-border/20">
                  {row.map((cell, j) => <td key={j} className="px-2 py-2 align-top">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
