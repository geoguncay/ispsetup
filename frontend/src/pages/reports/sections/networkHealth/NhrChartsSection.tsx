/**
 * Gráficas diarias de calidad y cortes.
 */
import { useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { Dispatch, SetStateAction } from 'react'
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import { TOOLTIP_STYLE, NetworkHealthReport } from '@/pages/reports/shared'
interface NhrChartsSectionProps {
  data: NetworkHealthReport
  rightChart: 'quality' | 'outages'
  setRightChart: Dispatch<SetStateAction<'quality' | 'outages'>>
}

export function NhrChartsSection({ data, rightChart, setRightChart }: NhrChartsSectionProps) {
  const xAxis = useChartXAxisLayout()
  return (
    <>
          {/* Gráficas diarias */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold text-foreground mb-1">Disponibilidad diaria (%)</h3>
              <p className="text-[11px] text-muted-foreground mb-3">
                Porcentaje de disponibilidad de suscriptores y uptime de sondeo API de routers.
              </p>
              {data.daily_trend.length === 0 ? (
                <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin datos históricos de presencia en el período.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} {...xAxis} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} width={42} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [`${Number(v).toFixed(2)}%`, name]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line
                      type="monotone"
                      dataKey="client_availability_pct"
                      name="Clientes (%)"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="router_uptime_pct"
                      name="Routers API (%)"
                      stroke="#38bdf8"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>

            <div className="glass-card p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {rightChart === 'quality' ? 'Calidad diaria (Latencia y Pérdida)' : 'Cortes registrados por día'}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {rightChart === 'quality'
                      ? 'Latencia media en ms y porcentaje promedio de pérdida de paquetes.'
                      : 'Cantidad de eventos de corte detectados cada día.'}
                  </p>
                </div>
                <div className="flex gap-1 bg-secondary/30 p-0.5 rounded-lg border border-border/50">
                  {([
                    { id: 'quality', label: 'Latencia' },
                    { id: 'outages', label: 'Cortes' },
                  ] as const).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRightChart(t.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${rightChart === t.id ? 'bg-brand-500/20 text-brand-300' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {data.daily_trend.length === 0 ? (
                <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin muestras registradas en el período.
                </div>
              ) : rightChart === 'quality' ? (
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} {...xAxis} />
                    <YAxis yAxisId="left" tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}ms`} width={48} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} width={38} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [
                        name.includes('Latencia') ? `${Number(v).toFixed(1)} ms` : `${Number(v).toFixed(2)}%`,
                        name,
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line
                      yAxisId="left"
                      type="monotone"
                      dataKey="avg_latency_ms"
                      name="Latencia (ms)"
                      stroke="#06b6d4"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="avg_packet_loss_pct"
                      name="Pérdida (%)"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis tick={{ fontSize: 10 }} allowDecimals={false} width={36} />
                    <Tooltip {...TOOLTIP_STYLE} formatter={(v: number) => [String(v), 'Cortes']} />
                    <Bar dataKey="outages_count" name="Cortes" fill="#ef4444" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
    </>
  )
}
