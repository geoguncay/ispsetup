import type { TrafficDataPoint } from '@/components/charts/TrafficChart'

const WIDTH = 240
const HEIGHT = 40

/** Trazo de la serie; cada hueco sin datos corta la línea y un punto suelto se ve como punto. */
function path(values: Array<number | null>, max: number): string {
  const step = values.length > 1 ? WIDTH / (values.length - 1) : 0
  let drawing = false
  return values
    .map((value, index) => {
      if (value === null) {
        drawing = false
        return ''
      }
      const x = (index * step).toFixed(1)
      const y = (HEIGHT - 2 - (value / max) * (HEIGHT - 4)).toFixed(1)
      const isolated = !drawing && (values[index + 1] ?? null) === null
      const command = drawing ? `L ${x} ${y}` : `M ${x} ${y}${isolated ? ' h 0.1' : ''}`
      drawing = true
      return command
    })
    .join(' ')
}

/** Mini gráfica de descarga y subida de una interfaz (los valores se leen en su tarjeta). */
export function Sparkline({ data }: { data: TrafficDataPoint[] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.rx_rate ?? 0, d.tx_rate ?? 0]))
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="w-full h-10" role="img" aria-label="Tendencia de descarga y subida">
      {(['rx_rate', 'tx_rate'] as const).map((key) => (
        <path
          key={key}
          d={path(data.map((d) => d[key]), max)}
          fill="none"
          strokeWidth={2}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          className={key === 'rx_rate' ? 'stroke-cyan-400' : 'stroke-violet-400'}
        />
      ))}
    </svg>
  )
}
