import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { formatAxisTime, useChartXAxisLayout } from './chartXAxis'

export interface TrafficDataPoint {
  timestamp: string | Date | number
  rx_rate: number | null // download in bps; null = sin datos
  tx_rate: number | null // upload in bps; null = sin datos
}

interface TrafficChartProps {
  data: TrafficDataPoint[]
  range: '1h' | '24h' | '7d' | '30d'
  height?: number | string
  /** false cuando los datos se refrescan seguido: la animación volvería a empezar cada vez. */
  animate?: boolean
}

export const formatSpeed = (bps: number) => {
  if (bps === 0) return '0 bps'
  if (bps >= 1_000_000_000) {
    return `${(bps / 1_000_000_000).toFixed(1)} Gbps`
  }
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(1)} Mbps`
  }
  if (bps >= 1_000) {
    return `${(bps / 1_000).toFixed(0)} Kbps`
  }
  return `${bps.toFixed(0)} bps`
}

function formatXAxis(value: string | Date, range: '1h' | '24h' | '7d' | '30d', hour12: boolean): string {
  const date = new Date(value)
  if (isNaN(date.getTime())) return String(value)

  switch (range) {
    case '1h':
      return formatAxisTime(date, hour12)
    case '24h':
      return formatAxisTime(date, hour12)
    case '7d':
      return date.toLocaleDateString([], { day: 'numeric', month: 'short' })
    case '30d':
      return date.toLocaleDateString([], { day: 'numeric', month: 'short' })
  }
}

const YAxisTick = ({ x, y, payload }: any) => {
  return (
    <g transform={`translate(${x},${y})`}>
      <text
        x={0}
        y={0}
        dy={3}
        textAnchor="end"
        fill="rgba(255, 255, 255, 0.45)"
        fontSize={9}
        fontFamily="monospace"
      >
        <tspan>{formatSpeed(Number(payload.value))}</tspan>
      </text>
    </g>
  )
}

const CustomTooltip = ({ active, payload, range, hour12 }: any) => {
  if (active && payload && payload.length && payload[0].payload.rx_rate != null) {
    const rx = payload.find((p: any) => p.dataKey === 'rx_rate')?.value ?? 0
    const tx = payload.find((p: any) => p.dataKey === 'tx_rate')?.value ?? 0
    const ts = payload[0].payload.timestamp

    let formattedDate = ''
    try {
      const date = new Date(ts)
      if (!isNaN(date.getTime())) {
        formattedDate = date.toLocaleString([], {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          second: range === 'live' ? '2-digit' : undefined,
          hour12,
        })
      } else {
        formattedDate = String(ts)
      }
    } catch {
      formattedDate = String(ts)
    }

    return (
      <div className="glass-card p-3 border border-border/40 backdrop-blur-md rounded-xl text-xs space-y-1.5 shadow-xl animate-fade-in">
        <p className="font-mono text-muted-foreground text-[10px] uppercase tracking-wider">{formattedDate}</p>
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-1.5 text-cyan-400 font-medium">
              <span className="w-2 h-2 rounded-full bg-cyan-400"></span>
              Descarga (RX)
            </span>
            <span className="font-mono font-bold text-foreground">{formatSpeed(rx)}</span>
          </div>
          <div className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-1.5 text-violet-400 font-medium">
              <span className="w-2 h-2 rounded-full bg-violet-400"></span>
              Subida (TX)
            </span>
            <span className="font-mono font-bold text-foreground">{formatSpeed(tx)}</span>
          </div>
        </div>
      </div>
    )
  }
  return null
}

export default function TrafficChart({ data, range, height = 300, animate = true }: TrafficChartProps) {
  const timeFormat = useTimeFormat()
  const hour12 = timeFormat === '12H'
  const xAxis = useChartXAxisLayout()

  // Un punto sin vecinos no forma línea: se dibuja como punto para que no desaparezca.
  const isolatedDot = (key: 'rx_rate' | 'tx_rate', color: string) => ({ cx, cy, index = 0 }: { cx?: number; cy?: number; index?: number }) => {
    const lonely = data[index]?.[key] != null && data[index - 1]?.[key] == null && data[index + 1]?.[key] == null
    return lonely
      ? <circle key={`${key}-${index}`} cx={cx} cy={cy} r={4} fill={color} />
      : <g key={`${key}-${index}`} />
  }

  return (
    <div className="relative w-full h-full min-h-[180px] font-sans">

      <div style={{ width: '100%', height: height }}>
        <ResponsiveContainer>
          <AreaChart
            data={data}
            margin={{ top: 20, right: 10, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id="colorRx" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#22d3ee" stopOpacity={0.25} />
                <stop offset="95%" stopColor="#22d3ee" stopOpacity={0.0} />
              </linearGradient>
              <linearGradient id="colorTx" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#a78bfa" stopOpacity={0.25} />
                <stop offset="95%" stopColor="#a78bfa" stopOpacity={0.0} />
              </linearGradient>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              vertical={true}
              stroke="rgba(255, 255, 255, 0.05)"
            />

            <XAxis
              dataKey="timestamp"
              tickFormatter={(value) => formatXAxis(value, range, hour12)}
              stroke="rgba(255, 255, 255, 0.3)"
              tick={xAxis.tick}
              minTickGap={xAxis.minTickGap}
              interval={xAxis.interval}
              angle={xAxis.angle}
              textAnchor={xAxis.textAnchor}
              height={xAxis.height}
              tickLine={true}
              axisLine={true}
              dy={8}
            />

            <YAxis
              width={72}
              tickFormatter={formatSpeed}
              tick={<YAxisTick />}
              tickMargin={8}
              stroke="rgba(255, 255, 255, 0.3)"
              tickLine={true}
              axisLine={true}
              dx={-4}
            />

            <Tooltip content={<CustomTooltip range={range} hour12={hour12} />} cursor={{ stroke: 'rgba(255, 255, 255, 0.1)' }} />

            <Area
              type="monotone"
              isAnimationActive={animate}
              dataKey="rx_rate"
              stroke="#22d3ee"
              strokeWidth={2}
              fillOpacity={1}
              fill="url(#colorRx)"
              dot={isolatedDot('rx_rate', '#22d3ee')}
              name="Descarga"
            />

            <Area
              type="monotone"
              isAnimationActive={animate}
              dataKey="tx_rate"
              stroke="#a78bfa"
              strokeWidth={2}
              fillOpacity={1}
              fill="url(#colorTx)"
              dot={isolatedDot('tx_rate', '#a78bfa')}
              name="Subida"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
