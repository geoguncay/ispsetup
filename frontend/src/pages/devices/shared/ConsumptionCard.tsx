import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatAxisTime } from '@/components/charts/chartXAxis'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
/** Consumo por intervalo: cada bucket trae bytes de bajada y subida por serie (interfaz o "total"). */
export interface ConsumptionData {
  unit: '5min' | 'hour' | 'day'
  buckets: Array<{ timestamp: string; interfaces: Record<string, { download_bytes: number; upload_bytes: number }> }>
}

/** Serie que se muestra: una interfaz de balanceador o la suma de clientes de un router. */
export interface ConsumptionItem {
  name: string
  label: string | null
}

// Orden categórico validado para fondo oscuro; el color sigue a la interfaz, no al filtro.
const INTERFACE_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767']
const OTHER_COLOR = '#898781'

interface ConsumptionCardProps {
  consumption: ConsumptionData
  /** Series que se suman (sin contar dos veces el mismo tráfico). */
  items: ConsumptionItem[]
  allNames: string[]
  periodLabel: string
  hour12: boolean
}

/** Consumo por hora o por día. Con una sola interfaz se separa en descarga y subida. */
export function ConsumptionCard({ consumption, items, allNames, periodLabel, hour12 }: ConsumptionCardProps) {
  const [showTable, setShowTable] = useState(false)
  const single = items.length === 1

  const series = single
    ? [
        { key: 'download', label: 'Descarga', color: '#22d3ee' },
        { key: 'upload', label: 'Subida', color: '#a78bfa' },
      ]
    : items.map((item) => ({
        key: item.name,
        label: item.label || item.name,
        color: INTERFACE_COLORS[allNames.indexOf(item.name)] ?? OTHER_COLOR,
      }))

  const rows = consumption.buckets.map((bucket) => {
    const row: Record<string, number> = { at: new Date(bucket.timestamp).getTime() }
    for (const item of items) {
      const used = bucket.interfaces[item.name]
      if (!used) continue
      if (single) {
        row.download = used.download_bytes
        row.upload = used.upload_bytes
      } else {
        row[item.name] = used.download_bytes + used.upload_bytes
      }
    }
    return row
  })
  const hasData = rows.some((row) => series.some((s) => row[s.key] !== undefined))
  const total = (row: Record<string, number>) => series.reduce((acc, s) => acc + (row[s.key] ?? 0), 0)

  const formatSlot = (at: number) =>
    consumption.unit !== 'day'
      ? formatAxisTime(new Date(at), hour12)
      : new Date(at).toLocaleDateString([], { day: '2-digit', month: 'short' })

  return (
    <section className="glass-card p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {consumption.unit === '5min' ? 'Consumo cada 5 min' : `Consumo por ${consumption.unit === 'hour' ? 'hora' : 'día'}`}
          </h3>
          <p className="text-[11px] text-muted-foreground">
            {single ? `${items[0].label || items[0].name} · ` : 'Descarga más subida por interfaz · '}{periodLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-sm" style={{ background: s.color }} />{s.label}
            </span>
          ))}
          {hasData && (
            <button type="button" onClick={() => setShowTable(!showTable)} className="btn-secondary text-[11px] py-1 px-2">
              {showTable ? 'Ver gráfica' : 'Ver tabla'}
            </button>
          )}
        </div>
      </div>

      {!hasData ? (
        <p className="py-10 text-center text-xs text-muted-foreground">Sin datos en este periodo.</p>
      ) : showTable ? (
        <div className="max-h-72 overflow-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>{consumption.unit === '5min' ? 'Intervalo' : consumption.unit === 'hour' ? 'Hora' : 'Día'}</th>
                {series.map((s) => <th key={s.key}>{s.label}</th>)}
                <th>Total</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs">
              {rows.map((row) => (
                <tr key={row.at}>
                  <td>{formatSlot(row.at)}</td>
                  {series.map((s) => <td key={s.key}>{row[s.key] === undefined ? '—' : formatBytes(row[s.key])}</td>)}
                  <td className="text-foreground">{series.some((s) => row[s.key] !== undefined) ? formatBytes(total(row)) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="h-60">
          <ResponsiveContainer>
            <BarChart data={rows} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255, 255, 255, 0.05)" />
              <XAxis dataKey="at" tickFormatter={formatSlot} tickLine={false} axisLine={false} minTickGap={16}
                tick={{ fontSize: 9, fill: 'rgba(255, 255, 255, 0.45)', fontFamily: 'monospace' }} />
              <YAxis width={72} tickFormatter={formatBytes} tickLine={false} axisLine={false}
                tick={{ fontSize: 9, fill: 'rgba(255, 255, 255, 0.45)', fontFamily: 'monospace' }} />
              <Tooltip
                cursor={{ fill: 'rgba(255, 255, 255, 0.05)' }}
                content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as Record<string, number> | undefined
                  if (!active || !row) return null
                  return (
                    <div className="glass-card p-3 text-xs space-y-1 shadow-xl">
                      <p className="font-mono text-[10px] text-muted-foreground">{formatSlot(row.at)}</p>
                      {series.map((s) => (
                        <p key={s.key} className="flex items-center justify-between gap-6">
                          <span className="flex items-center gap-1.5 text-muted-foreground">
                            <span className="w-2 h-2 rounded-sm" style={{ background: s.color }} />{s.label}
                          </span>
                          <span className="font-mono text-foreground">{row[s.key] === undefined ? '—' : formatBytes(row[s.key])}</span>
                        </p>
                      ))}
                      <p className="flex justify-between gap-6 border-t border-border/40 pt-1">
                        <span className="text-muted-foreground">Total</span>
                        <span className="font-mono text-foreground">{formatBytes(total(row))}</span>
                      </p>
                    </div>
                  )
                }}
              />
              {series.map((s, index) => (
                <Bar key={s.key} dataKey={s.key} stackId="used" fill={s.color} maxBarSize={24} isAnimationActive={false}
                  stroke="hsl(var(--card))" strokeWidth={1}
                  radius={index === series.length - 1 ? [4, 4, 0, 0] : 0} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
