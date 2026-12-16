/**
 * PtpLinkPage — presupuesto de enlace punto a punto: señal esperada, margen por modulación,
 * capacidad estimada y despeje de la zona de Fresnel.
 */
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { RadioTower, MapPin } from 'lucide-react'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { CHANNEL_WIDTHS, MAC_EFFICIENCY, haversineKm, linkBudget, profilePoints, type LinkInput } from './linkBudget'

interface State extends LinkInput {
  latA: string
  lngA: string
  latB: string
  lngB: string
}

const DEFAULTS: State = {
  freqMhz: 5800, distanceKm: 8, channelMhz: 40, streams: 2,
  txPowerDbm: 20, gainA: 25, gainB: 25, cableLossA: 0.5, cableLossB: 0.5, otherLoss: 2, requiredMargin: 15,
  heightA: 30, heightB: 25, obstacleHeight: 10, obstacleAt: 0.5, eirpLimit: 53,
  latA: '', lngA: '', latB: '', lngB: '',
}

const FREQ_PRESETS = [
  { label: '2,4 GHz', mhz: 2437 },
  { label: '5,2 GHz', mhz: 5200 },
  { label: '5,5 GHz', mhz: 5500 },
  { label: '5,8 GHz', mhz: 5800 },
  { label: '24 GHz', mhz: 24100 },
]

const db = (v: number, unit = 'dB') => `${v > 0 ? '+' : ''}${v.toFixed(1)} ${unit}`
const m = (v: number) => `${v.toFixed(1)} m`

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</p>
      {children}
    </div>
  )
}

function Profile({ input, clearanceRatio }: { input: LinkInput; clearanceRatio: number }) {
  const W = 760
  const H = 240
  const pad = { l: 44, r: 16, t: 14, b: 28 }
  const pts = profilePoints(input)
  const yMax = Math.max(...pts.map((p) => p.upper), input.obstacleHeight + earthAt(pts, input.obstacleAt), 1) * 1.1
  const x = (t: number) => pad.l + t * (W - pad.l - pad.r)
  const y = (h: number) => pad.t + (1 - h / yMax) * (H - pad.t - pad.b)
  const path = (key: 'los' | 'upper' | 'lower' | 'lower60' | 'ground') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t)},${y(p[key])}`).join(' ')
  const ellipse = `${path('upper')} ${[...pts].reverse().map((p) => `L${x(p.t)},${y(p.lower)}`).join(' ')} Z`
  const groundArea = `${path('ground')} L${x(1)},${y(0)} L${x(0)},${y(0)} Z`
  const obsBase = earthAt(pts, input.obstacleAt)
  const obsColor = clearanceRatio >= 0.6 ? 'fill-emerald-500/60' : clearanceRatio >= 0 ? 'fill-amber-500/70' : 'fill-red-500/70'

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Perfil del enlace con la zona de Fresnel">
      <path d={ellipse} className="fill-cyan-400/10 stroke-cyan-400/40" />
      <path d={path('lower60')} fill="none" strokeDasharray="4 4" className="stroke-cyan-300/60" />
      <path d={groundArea} className="fill-amber-900/40" />
      {input.obstacleHeight > 0 && (
        <rect x={x(input.obstacleAt) - 6} y={y(obsBase + input.obstacleHeight)} width={12} height={Math.max(y(obsBase) - y(obsBase + input.obstacleHeight), 1)} className={obsColor} rx={2} />
      )}
      <path d={path('los')} fill="none" strokeWidth={2} className="stroke-cyan-400" />
      <line x1={x(0)} x2={x(0)} y1={y(0)} y2={y(input.heightA)} strokeWidth={3} className="stroke-foreground/70" />
      <line x1={x(1)} x2={x(1)} y1={y(0)} y2={y(input.heightB)} strokeWidth={3} className="stroke-foreground/70" />
      <text x={x(0) + 6} y={y(input.heightA) - 4} className="fill-foreground text-[10px] font-semibold">A · {input.heightA} m</text>
      <text x={x(1) - 6} y={y(input.heightB) - 4} textAnchor="end" className="fill-foreground text-[10px] font-semibold">B · {input.heightB} m</text>
      <text x={x(0.5)} y={H - 10} textAnchor="middle" className="fill-muted-foreground text-[10px]">{input.distanceKm} km</text>
      <text x={pad.l - 6} y={y(0) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">0</text>
      <text x={pad.l - 6} y={y(yMax / 1.1) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">{Math.round(yMax / 1.1)} m</text>
    </svg>
  )
}

function earthAt(pts: ReturnType<typeof profilePoints>, t: number) {
  const k = Math.round(t * (pts.length - 1))
  return pts[Math.min(Math.max(k, 0), pts.length - 1)].ground
}

export function PtpLinkPage() {
  const [s, setS] = usePersistentState<State>('tools.ptp', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const valid = s.freqMhz > 0 && s.distanceKm > 0
  const r = valid ? linkBudget(s) : null

  const coords = [s.latA, s.lngA, s.latB, s.lngB].map(Number)
  const coordsOk = [s.latA, s.lngA, s.latB, s.lngB].every((v) => v.trim() !== '') && coords.every(Number.isFinite)
    && Math.abs(coords[0]) <= 90 && Math.abs(coords[2]) <= 90
  const coordKm = coordsOk ? haversineKm(coords[0], coords[1], coords[2], coords[3]) : null

  const fresnelTone = !r ? 'default' : r.clearanceRatio >= 0.6 ? 'good' : r.clearanceRatio >= 0 ? 'warn' : 'bad'

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={RadioTower}
        title="Presupuesto de enlace PtP"
        description="Calcula la señal que llegará al otro extremo de un enlace punto a punto, la modulación que puede sostener con margen, la capacidad estimada y si la zona de Fresnel queda despejada."
      />

      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <div className="glass-card p-4 space-y-5 h-fit">
          <Section title="Radio">
            <div className="flex flex-wrap gap-1.5">
              {FREQ_PRESETS.map((f) => (
                <button key={f.mhz} type="button" onClick={() => set('freqMhz', f.mhz)} className={`btn-secondary text-[11px] px-2 py-1 ${s.freqMhz === f.mhz ? 'ring-1 ring-brand-500' : ''}`}>{f.label}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Frecuencia" value={s.freqMhz} onChange={(v) => set('freqMhz', v)} suffix="MHz" min={100} />
              <NumberField label="Potencia TX" value={s.txPowerDbm} onChange={(v) => set('txPowerDbm', v)} suffix="dBm" />
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Ancho de canal</label>
                <select value={s.channelMhz} onChange={(e) => set('channelMhz', Number(e.target.value))} className="input-field text-sm">
                  {Object.keys(CHANNEL_WIDTHS).map((w) => <option key={w} value={w}>{w} MHz</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Flujos (MIMO)</label>
                <select value={s.streams} onChange={(e) => set('streams', Number(e.target.value) as 1 | 2)} className="input-field text-sm">
                  <option value={1}>1×1</option>
                  <option value={2}>2×2</option>
                </select>
              </div>
            </div>
          </Section>

          <Section title="Antenas y pérdidas">
            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Ganancia A" value={s.gainA} onChange={(v) => set('gainA', v)} suffix="dBi" />
              <NumberField label="Ganancia B" value={s.gainB} onChange={(v) => set('gainB', v)} suffix="dBi" />
              <NumberField label="Cable / conector A" value={s.cableLossA} onChange={(v) => set('cableLossA', v)} suffix="dB" step={0.1} min={0} />
              <NumberField label="Cable / conector B" value={s.cableLossB} onChange={(v) => set('cableLossB', v)} suffix="dB" step={0.1} min={0} />
              <NumberField label="Otras pérdidas" value={s.otherLoss} onChange={(v) => set('otherLoss', v)} suffix="dB" step={0.5} min={0} hint="Lluvia, vegetación, alineación" />
              <NumberField label="Margen exigido" value={s.requiredMargin} onChange={(v) => set('requiredMargin', v)} suffix="dB" min={0} hint="10–20 dB recomendado" />
              <NumberField label="Límite de EIRP" value={s.eirpLimit} onChange={(v) => set('eirpLimit', v)} suffix="dBm" hint="FCC 5,8 GHz PtP: 53 dBm. Revisa tu país." />
            </div>
          </Section>

          <Section title="Trayecto">
            <NumberField label="Distancia" value={s.distanceKm} onChange={(v) => set('distanceKm', v)} suffix="km" step={0.1} min={0.01} />
            <details className="rounded-lg border border-border/50 p-2.5 text-xs">
              <summary className="cursor-pointer text-muted-foreground flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5 inline" /> Calcular la distancia con coordenadas</summary>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {(['latA', 'lngA', 'latB', 'lngB'] as const).map((key) => (
                  <input key={key} value={s[key]} onChange={(e) => set(key, e.target.value)} placeholder={{ latA: 'Latitud A', lngA: 'Longitud A', latB: 'Latitud B', lngB: 'Longitud B' }[key]} className="input-field font-mono text-xs" />
                ))}
              </div>
              {coordKm !== null && (
                <button type="button" onClick={() => set('distanceKm', +coordKm.toFixed(3))} className="btn-secondary text-[11px] px-2 py-1 mt-2">
                  Usar {coordKm.toFixed(3)} km
                </button>
              )}
            </details>
            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Altura antena A" value={s.heightA} onChange={(v) => set('heightA', v)} suffix="m" min={0} />
              <NumberField label="Altura antena B" value={s.heightB} onChange={(v) => set('heightB', v)} suffix="m" min={0} />
              <NumberField label="Obstáculo más alto" value={s.obstacleHeight} onChange={(v) => set('obstacleHeight', v)} suffix="m" min={0} hint="Árboles, edificios, loma" />
              <NumberField label="Ubicación del obstáculo" value={Math.round(s.obstacleAt * 100)} onChange={(v) => set('obstacleAt', Math.min(99, Math.max(1, v)) / 100)} suffix="%" min={1} hint="Desde A (50 % = mitad)" />
            </div>
            <p className="text-[10px] text-muted-foreground">Se asume terreno a la misma cota en ambos extremos. Para el terreno real usa <Link to="/tools/terrain" className="text-cyan-400 hover:underline">Perfil de terreno y Fresnel</Link>.</p>
          </Section>
        </div>

        {r && (
          <div className="space-y-4 min-w-0">
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
              <Stat label="Señal recibida" value={`${r.rsl.toFixed(1)} dBm`} hint={`FSPL ${r.fspl.toFixed(1)} dB`} tone={r.rsl >= -65 ? 'good' : r.rsl >= -75 ? 'warn' : 'bad'} />
              <Stat label="Modulación con margen" value={r.best ? r.best.id : '—'} hint={r.best ? `${r.best.modulation} · margen ${db(r.best.margin)}` : `Ninguna llega a ${s.requiredMargin} dB de margen`} tone={r.best ? 'accent' : 'bad'} />
              <Stat label="Capacidad estimada" value={r.best ? `${Math.round(r.best.throughput)} Mbps` : '—'} hint={r.best ? `PHY ${Math.round(r.best.phy)} Mbps` : undefined} tone={r.best ? 'good' : 'default'} />
              <Stat label="Despeje Fresnel" value={`${Math.round(r.clearanceRatio * 100)} %`} hint={`Mínimo recomendado 60 % · radio ${m(r.fresnelAtObstacle)}`} tone={fresnelTone} />
            </div>

            {r.eirp > s.eirpLimit && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
                El EIRP ({r.eirp.toFixed(1)} dBm) supera el límite indicado ({s.eirpLimit} dBm). Baja la potencia de transmisión a {(s.txPowerDbm - (r.eirp - s.eirpLimit)).toFixed(1)} dBm o menos.
              </p>
            )}
            {r.rsl > -35 && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
                Señal muy fuerte (más de −35 dBm): puede saturar el receptor. Baja la potencia.
              </p>
            )}
            {r.clearanceRatio < 0.6 && (
              <p className={`rounded-lg border p-2.5 text-xs ${r.clearanceRatio < 0 ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'}`}>
                {r.clearanceRatio < 0 ? 'El obstáculo corta la línea de vista.' : 'El obstáculo invade la zona de Fresnel: habrá pérdidas extra e inestabilidad.'}{' '}
                Con antenas de la misma altura harían falta al menos <span className="font-mono">{m(r.minEqualHeight)}</span> en cada extremo.
              </p>
            )}

            <div className="glass-card p-4 space-y-2">
              <p className="text-sm font-semibold text-foreground">Perfil del enlace</p>
              <Profile input={s} clearanceRatio={r.clearanceRatio} />
              <p className="text-[11px] text-muted-foreground">
                Línea de vista (cian), 1.ª zona de Fresnel y su 60 % (punteada), curvatura terrestre con k = 4/3 ({m(r.bulgeMid)} en la mitad) y el obstáculo.
              </p>
            </div>

            <div className="grid gap-4 xl:grid-cols-[1fr_280px]">
              <div className="glass-card p-4 overflow-x-auto">
                <p className="text-sm font-semibold text-foreground mb-2">Margen por modulación</p>
                <table className="w-full text-xs font-mono">
                  <thead className="text-muted-foreground">
                    <tr><th className="text-left py-1">MCS</th><th className="text-left">Modulación</th><th className="text-right">Sensibilidad</th><th className="text-right">Margen</th><th className="text-right">Capacidad</th></tr>
                  </thead>
                  <tbody>
                    {r.mcs.map((row) => (
                      <tr key={row.id} className={`border-t border-border/30 ${row.id === r.best?.id ? 'bg-cyan-500/10' : ''}`}>
                        <td className="py-1">{row.id}</td>
                        <td>{row.modulation}</td>
                        <td className="text-right">{row.sensitivity} dBm</td>
                        <td className={`text-right ${row.ok ? 'text-emerald-400' : row.margin >= 0 ? 'text-amber-400' : 'text-red-400'}`}>{db(row.margin)}</td>
                        <td className="text-right">{Math.round(row.throughput)} Mbps</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[10px] text-muted-foreground">
                  Sensibilidades típicas 802.11n/ac en 5 GHz; revisa la hoja de datos de tu radio. Capacidad real ≈ {MAC_EFFICIENCY * 100} % de la tasa física.
                </p>
              </div>
              <div className="glass-card p-4 text-xs space-y-1.5">
                <p className="text-sm font-semibold text-foreground mb-2">Cálculo</p>
                <div className="flex justify-between"><span className="text-muted-foreground">Potencia TX</span><span className="font-mono">{s.txPowerDbm.toFixed(1)} dBm</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">+ Antena A − cable</span><span className="font-mono">{db(s.gainA - s.cableLossA)}</span></div>
                <div className="flex justify-between border-t border-border/40 pt-1"><span className="text-muted-foreground">= EIRP</span><span className="font-mono">{r.eirp.toFixed(1)} dBm</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">− Espacio libre</span><span className="font-mono">{db(-r.fspl)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">− Otras pérdidas</span><span className="font-mono">{db(-s.otherLoss)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">+ Antena B − cable</span><span className="font-mono">{db(s.gainB - s.cableLossB)}</span></div>
                <div className="flex justify-between border-t border-border/40 pt-1 font-semibold"><span>= Señal recibida</span><span className="font-mono">{r.rsl.toFixed(1)} dBm</span></div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
