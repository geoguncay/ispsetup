/**
 * Diagrama de la cascada: troncal OLT → desbalanceados (izquierda a derecha), y en cada
 * derivación la NAP con sus clientes, coloreados según la potencia que les llega.
 */
import { TERMINAL, type NetworkParams, type PowerStatus, type StageResult } from './calc'

const W = 176 // ancho de cada etapa
const X0 = 120 // fin de la caja de la OLT
const Y = 70 // altura de la troncal
const NAP_Y = 178
const ONT_Y = 246
const MAX_ONTS = 8

const STATUS_FILL: Record<PowerStatus, string> = {
  ok: 'fill-emerald-400',
  'low-margin': 'fill-amber-400',
  below: 'fill-red-400',
  overload: 'fill-orange-400',
}
const STATUS_STROKE: Record<PowerStatus, string> = {
  ok: 'stroke-emerald-400/70',
  'low-margin': 'stroke-amber-400/70',
  below: 'stroke-red-400/70',
  overload: 'stroke-orange-400/70',
}
const STATUS_LABEL: Record<PowerStatus, string> = {
  ok: 'En rango',
  'low-margin': 'Sin margen',
  below: 'Bajo sensibilidad',
  overload: 'Saturado',
}

const dbm = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`
const km = (v: number) => (v < 1 ? `${Math.round(v * 1000)} m` : `${+v.toFixed(2)} km`)

export function Topology({ results, params, totalStages, onSelect }: {
  results: StageResult[]
  params: NetworkParams
  totalStages: number
  onSelect: (stageId: string) => void
}) {
  const sx = (i: number) => X0 + W * i + W * 0.62
  const last = results[results.length - 1]
  const endsOpen = last?.through !== null && last?.through !== undefined
  const width = X0 + W * results.length + (endsOpen ? 120 : 30)
  const height = 300
  const unpowered = totalStages - results.length

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="max-w-none" role="img" aria-label="Topología de la cascada de splitters">
          {/* OLT */}
          <rect x={12} y={Y - 26} width={X0 - 24} height={52} rx={8} className="fill-cyan-500/15 stroke-cyan-400/60" />
          <text x={(X0 - 12) / 2 + 6} y={Y - 5} textAnchor="middle" className="fill-foreground text-[13px] font-semibold">OLT</text>
          <text x={(X0 - 12) / 2 + 6} y={Y + 13} textAnchor="middle" className="fill-cyan-400 text-[11px] font-mono">{dbm(params.oltPower)} dBm</text>

          {results.map((r, i) => {
            const x = sx(i)
            const from = i === 0 ? X0 - 12 : sx(i - 1) + 16
            const terminal = r.stage.ratio === TERMINAL
            const to = terminal ? x : x - 16
            const hasNap = r.stage.napPorts > 0
            const onts = Math.min(r.stage.napPorts, MAX_ONTS)
            const fan = Math.min(W - 36, 18 * Math.max(onts - 1, 1))
            const ontX = (k: number) => (onts <= 1 ? x : x - fan / 2 + (fan * k) / (onts - 1))
            const color = hasNap ? r.status : null
            return (
              <g key={r.stage.id} className="cursor-pointer" onClick={() => onSelect(r.stage.id)}>
                <title>
                  {`Etapa ${i + 1}${r.ratio ? ` · ${r.ratio.id}` : ' · terminal'}\n` +
                    `Entrada ${dbm(r.input)} dBm (tramo −${r.lineLoss.toFixed(2)} dB)\n` +
                    `Derivación ${dbm(r.tap)} dBm` +
                    (hasNap ? `\nCliente ${dbm(r.client)} dBm · ${STATUS_LABEL[r.status]}` : '') +
                    (r.through !== null ? `\nPasante ${dbm(r.through)} dBm` : '') +
                    '\nClic para editar'}
                </title>
                {/* Tramo de troncal */}
                <line x1={from} y1={Y} x2={to} y2={Y} strokeWidth={3} className="stroke-sky-300/70" />
                <text x={(from + to) / 2} y={Y + 20} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                  {km(r.stage.distanceKm)}{r.stage.splices ? ` · ${r.stage.splices} emp.` : ''}
                </text>
                <text x={(from + to) / 2} y={Y + 32} textAnchor="middle" className="fill-muted-foreground/70 text-[10px] font-mono">−{r.lineLoss.toFixed(2)} dB</text>

                {/* Splitter desbalanceado */}
                {terminal ? (
                  <circle cx={x} cy={Y} r={6} className="fill-sky-300" />
                ) : (
                  <>
                    <rect x={x - 16} y={Y - 16} width={32} height={32} rx={6} className="fill-card stroke-sky-300 hover:fill-secondary" strokeWidth={1.5} />
                    <text x={x} y={Y - 2} textAnchor="middle" className="fill-foreground text-[9px] font-mono font-semibold">{r.ratio!.tapPct}</text>
                    <text x={x} y={Y + 9} textAnchor="middle" className="fill-muted-foreground text-[8px] font-mono">{100 - r.ratio!.tapPct}</text>
                    <text x={x} y={Y - 24} textAnchor="middle" className="fill-foreground text-[10px] font-mono">{r.ratio!.id}</text>
                    {r.through !== null && (
                      <text x={x + 22} y={Y - 6} className="fill-sky-300 text-[10px] font-mono">{dbm(r.through)}</text>
                    )}
                  </>
                )}

                {/* Derivación hacia la NAP */}
                <line x1={x} y1={terminal ? Y + 6 : Y + 16} x2={x} y2={hasNap ? NAP_Y - 13 : Y + 70} strokeWidth={2} strokeDasharray={hasNap ? undefined : '4 3'} className={color ? STATUS_STROKE[color] : 'stroke-muted-foreground/50'} />
                <text x={x + 6} y={(Y + NAP_Y) / 2 + 4} className="fill-foreground text-[10px] font-mono">{dbm(r.tap)}</text>
                {!hasNap && <text x={x} y={Y + 84} textAnchor="middle" className="fill-muted-foreground text-[10px]">sin NAP</text>}

                {hasNap && color && (
                  <>
                    <rect x={x - 30} y={NAP_Y - 13} width={60} height={26} rx={5} className="fill-card stroke-border hover:fill-secondary" />
                    <text x={x} y={NAP_Y + 4} textAnchor="middle" className="fill-foreground text-[11px] font-mono font-semibold">NAP 1×{r.stage.napPorts}</text>
                    {Array.from({ length: onts }, (_, k) => (
                      <g key={k}>
                        <line x1={x} y1={NAP_Y + 13} x2={ontX(k)} y2={ONT_Y - 5} strokeWidth={1} className={STATUS_STROKE[color]} />
                        <rect x={ontX(k) - 4.5} y={ONT_Y - 5} width={9} height={9} rx={2} className={STATUS_FILL[color]} />
                      </g>
                    ))}
                    <text x={x} y={ONT_Y + 22} textAnchor="middle" className={`${STATUS_FILL[color]} text-[12px] font-mono font-semibold`}>{dbm(r.client)} dBm</text>
                    <text x={x} y={ONT_Y + 36} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                      {r.stage.napPorts} clientes · {STATUS_LABEL[r.status]}
                    </text>
                    <text x={x} y={ONT_Y + 48} textAnchor="middle" className="fill-muted-foreground/70 text-[9px]">acometida {km(r.stage.dropKm)}</text>
                  </>
                )}
              </g>
            )
          })}

          {/* Fin de la troncal */}
          {endsOpen && last && (
            <>
              <line x1={sx(results.length - 1) + 16} y1={Y} x2={width - 70} y2={Y} strokeWidth={3} strokeDasharray="6 4" className="stroke-sky-300/50" />
              <text x={width - 64} y={Y - 4} className="fill-muted-foreground text-[10px]">sobrante</text>
              <text x={width - 64} y={Y + 10} className="fill-sky-300 text-[11px] font-mono">{dbm(last.through!)}</text>
            </>
          )}
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {(['ok', 'low-margin', 'below', 'overload'] as PowerStatus[]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <svg width="10" height="10"><rect width="10" height="10" rx="2" className={STATUS_FILL[s]} /></svg>
            {STATUS_LABEL[s]}
          </span>
        ))}
        <span>· Potencias en dBm. Celeste: pasante por la troncal. Clic en una etapa para editarla.</span>
        {unpowered > 0 && <span className="text-amber-400">{unpowered} etapa(s) sin señal después de la terminal.</span>}
        {results.some((r) => r.stage.napPorts > MAX_ONTS) && <span>Se dibujan hasta {MAX_ONTS} clientes por NAP.</span>}
      </div>
    </div>
  )
}
