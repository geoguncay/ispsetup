import { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import { PortStatusBadge } from '../PortStatusBadge'
import type { LbInterface } from '../types'
import { Sparkline } from './Sparkline'
import { formatDuration, liveRates, ROLE_LABEL, type InterfaceStats } from './statsData'

interface InterfaceStatsCardProps {
  item: InterfaceStats
  live: LbInterface | undefined
  series: TrafficDataPoint[]
  formatMoment: (iso: string | null) => string
}

export function InterfaceStatsCard({ item, live, series, formatMoment }: InterfaceStatsCardProps) {
  const rates = liveRates(item, live)
  const hasData = item.download_avg_bps !== null

  return (
    <article className="glass-card p-4 space-y-3">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-foreground truncate">{item.label || item.name}</h4>
          <p className="text-[11px] text-muted-foreground font-mono truncate">
            {ROLE_LABEL[item.role]} · {item.name}{live?.address ? ` · ${live.address}` : ''}
          </p>
        </div>
        {live ? (
          <PortStatusBadge running={live.running} disabled={live.disabled} />
        ) : (
          <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/20 whitespace-nowrap">
            Sin dato
          </span>
        )}
      </header>

      <p className="text-xs font-mono">
        <span className="text-muted-foreground font-sans">Ahora </span>
        {rates ? (
          <span className="text-foreground">↓ {formatSpeed(rates.download)} · ↑ {formatSpeed(rates.upload)}</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </p>

      {hasData ? (
        <>
          <Sparkline data={series} />
          <table className="w-full text-xs">
            <thead>
              <tr className="text-muted-foreground">
                <th className="text-left font-medium py-1" />
                <th className="text-right font-medium">
                  <span className="inline-block w-2 h-2 rounded-full bg-cyan-400 mr-1" />Descarga
                </th>
                <th className="text-right font-medium">
                  <span className="inline-block w-2 h-2 rounded-full bg-violet-400 mr-1" />Subida
                </th>
              </tr>
            </thead>
            <tbody className="font-mono text-foreground">
              <Row label="Consumo" down={formatBytes(item.download_bytes)} up={formatBytes(item.upload_bytes)} />
              <Row label="Promedio" down={formatSpeed(item.download_avg_bps ?? 0)} up={formatSpeed(item.upload_avg_bps ?? 0)} />
              <Row
                label="Pico"
                down={formatSpeed(item.download_peak_bps ?? 0)}
                up={formatSpeed(item.upload_peak_bps ?? 0)}
                downTitle={formatMoment(item.download_peak_at)}
                upTitle={formatMoment(item.upload_peak_at)}
              />
            </tbody>
          </table>
          <dl className="grid grid-cols-3 gap-2 border-t border-border/40 pt-2 text-center">
            <Figure label="Activo" value={item.availability_pct === null ? '—' : `${item.availability_pct}%`} />
            <Figure label="Caídas" value={String(item.outages)} />
            <Figure label="Tiempo caído" value={item.down_seconds ? formatDuration(item.down_seconds) : '0'} />
          </dl>
          {item.coverage_pct < 95 && (
            <p className="text-[11px] text-muted-foreground">Hay datos del {item.coverage_pct}% del periodo.</p>
          )}
        </>
      ) : (
        <p className="py-6 text-center text-xs text-muted-foreground">Sin datos en este periodo.</p>
      )}
    </article>
  )
}

function Row({ label, down, up, downTitle, upTitle }: {
  label: string
  down: string
  up: string
  downTitle?: string
  upTitle?: string
}) {
  return (
    <tr>
      <td className="text-left font-sans text-muted-foreground py-0.5">{label}</td>
      <td className="text-right" title={downTitle}>{down}</td>
      <td className="text-right" title={upTitle}>{up}</td>
    </tr>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold text-foreground">{value}</dd>
    </div>
  )
}
