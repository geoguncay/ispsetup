import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { formatVolume } from '@/lib/traffic'

export interface TrafficVolumePoint {
  timestamp: string | Date | number
  download_bytes: number
  upload_bytes: number
  total_bytes: number
}

interface TrafficVolumeChartProps {
  data: TrafficVolumePoint[]
  periodStart: string
  periodEnd: string
  height?: number | string
}

interface VolumeTooltipProps {
  active?: boolean
  payload?: Array<{
    payload: TrafficVolumePoint & { timestamp_value: number }
  }>
  hour12: boolean
}

function VolumeTooltip({ active, payload, hour12 }: VolumeTooltipProps) {
  if (!active || !payload?.length) return null
  const point = payload[0].payload
  const date = new Date(point.timestamp)

  return (
    <div className="glass-card p-3 border border-border/40 rounded-xl text-xs space-y-1.5 shadow-xl">
      <p className="font-mono text-muted-foreground text-[10px] uppercase tracking-wider">
        {date.toLocaleString([], {
          day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12,
        })}
      </p>
      <p className="flex justify-between gap-6 text-cyan-400">
        <span>Descargado</span>
        <strong className="font-mono text-foreground">{formatVolume(point.download_bytes)}</strong>
      </p>
      <p className="flex justify-between gap-6 text-violet-400">
        <span>Subido</span>
        <strong className="font-mono text-foreground">{formatVolume(point.upload_bytes)}</strong>
      </p>
      <p className="flex justify-between gap-6 pt-1 border-t border-border/40">
        <span>Total</span>
        <strong className="font-mono">{formatVolume(point.total_bytes)}</strong>
      </p>
    </div>
  )
}

/** Volumen por intervalo. Sin etiquetas de hora (la fecha va en el tooltip), pero con eje temporal oculto
 *  para que cada punto quede en su momento real y un hueco sin mediciones se vea como tal. */
export default function TrafficVolumeChart({
  data, periodStart, periodEnd, height = 300,
}: TrafficVolumeChartProps) {
  const hour12 = useTimeFormat() === '12H'
  const chartData = data
    .map((point) => ({ ...point, timestamp_value: new Date(point.timestamp).getTime() }))
    .sort((a, b) => a.timestamp_value - b.timestamp_value)
  const domainStart = new Date(periodStart).getTime()
  // La API devuelve el límite final exclusivo; restar 1 ms evita rotular
  // el inicio de la siguiente hora o del siguiente día.
  const domainEnd = new Date(periodEnd).getTime() - 1

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer>
        <AreaChart data={chartData} margin={{ top: 20, right: 10, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="volumeDownload" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#22d3ee" stopOpacity={0.25} />
              <stop offset="95%" stopColor="#22d3ee" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="volumeUpload" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#a78bfa" stopOpacity={0.25} />
              <stop offset="95%" stopColor="#a78bfa" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,.05)" />
          <XAxis dataKey="timestamp_value" type="number" domain={[domainStart, domainEnd]} hide />
          <YAxis
            width={72}
            tickFormatter={formatVolume}
            tick={{ fontSize: 9, fill: 'rgba(255,255,255,.45)', fontFamily: 'monospace' }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip content={<VolumeTooltip hour12={hour12} />} cursor={{ stroke: 'rgba(255,255,255,.1)' }} />
          <Area
            type="monotone"
            dataKey="download_bytes"
            stroke="#22d3ee"
            strokeWidth={2}
            fill="url(#volumeDownload)"
            name="Descarga"
            connectNulls={false}
          />
          <Area
            type="monotone"
            dataKey="upload_bytes"
            stroke="#a78bfa"
            strokeWidth={2}
            fill="url(#volumeUpload)"
            name="Subida"
            connectNulls={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
