import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Empty, Legend, Section } from '../stats/chartKit'
import { AXIS, GRID, SERIES, TOOLTIP_STYLE } from '../stats/chartTheme'
import { money } from './types'
import type { MonthlyBillingPoint } from './types'

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const monthLabel = (m: string) => {
  const [year, month] = m.split('-')
  return `${MONTHS[Number(month) - 1]} ${year.slice(2)}`
}

/**
 * Facturado vs. cobrado por mes: barras agrupadas en un solo eje ($), con leyenda, tooltip por mes
 * (incluye el saldo al cierre) y vista de tabla.
 */
export function BillingMonthlyChart({ data }: { data: MonthlyBillingPoint[] }) {
  const [asTable, setAsTable] = useState(false)
  const empty = data.every((p) => p.invoiced === 0 && p.paid === 0)

  return (
    <Section
      title="Facturado y cobrado por mes"
      subtitle={`Últimos ${data.length} meses, por fecha de emisión y de pago.`}
      actions={
        <button onClick={() => setAsTable((v) => !v)} className="text-[11px] text-muted-foreground hover:text-foreground underline-offset-2 hover:underline">
          {asTable ? 'Ver gráfica' : 'Ver tabla'}
        </button>
      }
    >
      {empty ? (
        <Empty>Sin facturas ni pagos en este periodo.</Empty>
      ) : asTable ? (
        <div className="overflow-x-auto">
          <table className="data-table text-xs">
            <thead>
              <tr><th>Mes</th><th className="text-right">Facturado</th><th className="text-right">Cobrado</th><th className="text-right">Ajustes a favor</th><th className="text-right">Saldo al cierre</th></tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.month}>
                  <td>{monthLabel(p.month)}</td>
                  <td className="text-right font-mono">{money(p.invoiced)}</td>
                  <td className="text-right font-mono">{money(p.paid)}</td>
                  <td className="text-right font-mono">{money(p.credits)}</td>
                  <td className="text-right font-mono">{money(p.balance_end)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-2">
          <Legend items={[
            { label: 'Facturado', color: SERIES.primary, square: true },
            { label: 'Cobrado', color: SERIES.secondary, square: true },
          ]} />
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
                <XAxis dataKey="month" tickFormatter={monthLabel} minTickGap={16} {...AXIS} />
                <YAxis tickFormatter={(v) => `$${v}`} width={56} {...AXIS} />
                <Tooltip
                  {...TOOLTIP_STYLE}
                  cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                  labelFormatter={(v) => monthLabel(String(v))}
                  formatter={(v, name) => [money(v as number), name === 'invoiced' ? 'Facturado' : 'Cobrado']}
                />
                <Bar dataKey="invoiced" fill={SERIES.primary} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                <Bar dataKey="paid" fill={SERIES.secondary} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <MonthlyBalanceStrip data={data} />
        </div>
      )}
    </Section>
  )
}

/** Saldo al cierre de los últimos meses como texto (el gráfico no lleva un segundo eje). */
function MonthlyBalanceStrip({ data }: { data: MonthlyBillingPoint[] }) {
  const last = data.slice(-6)
  return (
    <ul className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
      <li className="py-0.5">Saldo al cierre:</li>
      {last.map((p) => (
        <li key={p.month} className="rounded border border-border px-2 py-0.5">
          {monthLabel(p.month)}: <span className="font-mono text-foreground">{money(p.balance_end)}</span>
        </li>
      ))}
    </ul>
  )
}
