/**
 * TerrainProfilePage — perfil de terreno y zona de Fresnel entre dos puntos, con la elevación real.
 * Los extremos salen de los equipos del mapa (routers, APs, clientes), de un enlace del mapa o de
 * coordenadas escritas a mano. Es la misma herramienta del panel del mapa, como página propia.
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Mountain, Loader2, ArrowLeftRight, RadioTower, Search } from 'lucide-react'
import api from '@/services/api'
import type { TopologySnapshot } from '@/pages/maps/types'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { SAMPLES, bearing, buildProfile, ptpHandoff, sampleCoords, type Endpoint, type Profile } from './profile'

interface Node extends Endpoint {
  key: string
  kind: string
  freqMhz?: number | null
}

interface State {
  a: Endpoint
  b: Endpoint
  freqMhz: number
}

const DEFAULTS: State = {
  a: { name: 'Punto A', lat: -0.18, lng: -78.47, height: 30 },
  b: { name: 'Punto B', lat: -0.22, lng: -78.5, height: 12 },
  freqMhz: 5800,
}

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`)
const deg = (d: number) => `${d.toFixed(1)}°`

function nodesFrom(snap: TopologySnapshot | undefined): Node[] {
  if (!snap) return []
  const out: Node[] = []
  for (const r of snap.routers) if (r.latitude != null && r.longitude != null) out.push({ key: `router:${r.id}`, kind: 'Router', name: r.name, lat: r.latitude, lng: r.longitude, height: 15 })
  for (const ap of snap.access_points) if (ap.latitude != null && ap.longitude != null) out.push({ key: `ap:${ap.id}`, kind: ap.role === 'station' ? 'Station' : 'AP', name: ap.name, lat: ap.latitude, lng: ap.longitude, height: ap.antenna_height_m ?? 12, freqMhz: ap.frequency_mhz })
  for (const lb of snap.load_balancers) if (lb.latitude != null && lb.longitude != null) out.push({ key: `load_balancer:${lb.id}`, kind: 'Balanceador', name: lb.name, lat: lb.latitude, lng: lb.longitude, height: 15 })
  for (const c of snap.clients) if (c.latitude != null && c.longitude != null) out.push({ key: `client:${c.id}`, kind: 'Cliente', name: c.full_name, lat: c.latitude, lng: c.longitude, height: 6 })
  return out
}

function EndpointEditor({ label, value, onChange, nodes }: { label: string; value: Endpoint; onChange: (e: Endpoint) => void; nodes: Node[] }) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const matches = q.length >= 2 ? nodes.filter((n) => n.name.toLowerCase().includes(q)).slice(0, 8) : []
  return (
    <div className="glass-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-foreground">{label}</p>
        <span className="text-xs text-muted-foreground truncate">{value.name}</span>
      </div>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar equipo o cliente del mapa" className="input-field pl-8 text-sm" />
        {matches.length > 0 && (
          <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-border bg-card shadow-xl">
            {matches.map((n) => (
              <button key={n.key} type="button" onClick={() => { onChange({ name: n.name, lat: n.lat, lng: n.lng, height: n.height }); setQuery('') }} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-secondary/60">
                <span className="truncate text-foreground">{n.name}</span>
                <span className="text-[10px] text-muted-foreground">{n.kind}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <NumberField label="Latitud" value={value.lat} onChange={(v) => onChange({ ...value, name: value.name, lat: v })} step={0.00001} />
        <NumberField label="Longitud" value={value.lng} onChange={(v) => onChange({ ...value, lng: v })} step={0.00001} />
        <NumberField label="Antena" value={value.height} onChange={(v) => onChange({ ...value, height: Math.max(0, v) })} suffix="m" min={0} />
      </div>
    </div>
  )
}

function ProfileChart({ p, freqMhz }: { p: Profile; freqMhz: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 900
  const H = 320
  const pad = { l: 52, r: 16, t: 16, b: 30 }
  const minY = Math.min(...p.pts.map((x) => x.terrain)) - 10
  const maxY = Math.max(...p.pts.map((x) => Math.max(x.los + x.r1, x.terrain))) + 10
  const x = (t: number) => pad.l + t * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - (v - minY) / (maxY - minY)) * (H - pad.t - pad.b)
  const line = (f: (pt: Profile['pts'][number]) => number) => p.pts.map((pt, i) => `${i ? 'L' : 'M'}${x(pt.t).toFixed(1)},${y(f(pt)).toFixed(1)}`).join(' ')
  const band = (k: number) => `${line((pt) => pt.los + pt.r1 * k)} ${[...p.pts].reverse().map((pt) => `L${x(pt.t).toFixed(1)},${y(pt.los - pt.r1 * k).toFixed(1)}`).join(' ')} Z`
  const ground = `${line((pt) => pt.terrain)} L${x(1)},${H - pad.b} L${x(0)},${H - pad.b} Z`
  const state = p.minClearance < 0 ? 'bad' : p.minClearance < 0.6 ? 'warn' : 'ok'
  const stroke = { ok: 'stroke-sky-400', warn: 'stroke-amber-400', bad: 'stroke-red-400' }[state]
  const fill = { ok: 'fill-sky-400/10', warn: 'fill-amber-400/10', bad: 'fill-red-400/10' }[state]
  const step = maxY - minY > 400 ? 100 : maxY - minY > 150 ? 50 : 20
  const ticks: number[] = []
  for (let v = Math.ceil(minY / step) * step; v <= maxY; v += step) ticks.push(v)
  const hv = hover != null ? p.pts[hover] : null

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`Perfil de terreno a ${freqMhz} MHz`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const t = ((e.clientX - rect.left) / rect.width * W - pad.l) / (W - pad.l - pad.r)
          setHover(t < 0 || t > 1 ? null : Math.round(t * (p.pts.length - 1)))
        }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="stroke-border/30" />
            <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" className="fill-muted-foreground text-[10px] font-mono">{v} m</text>
          </g>
        ))}
        <path d={band(1)} className={`${fill} ${stroke}`} strokeOpacity={0.5} />
        <path d={band(0.6)} fill="none" strokeDasharray="4 4" className={stroke} strokeOpacity={0.8} />
        <path d={ground} className="fill-amber-900/50 stroke-amber-600/70" />
        <path d={line((pt) => pt.los)} fill="none" strokeWidth={2} className="stroke-cyan-300" />
        <line x1={x(0)} x2={x(0)} y1={y(p.startGround)} y2={y(p.startAnt)} strokeWidth={3} className="stroke-foreground/80" />
        <line x1={x(1)} x2={x(1)} y1={y(p.endGround)} y2={y(p.endAnt)} strokeWidth={3} className="stroke-foreground/80" />
        {p.worst && <circle cx={x(p.worst.t)} cy={y(p.worst.terrain)} r={4} className={state === 'ok' ? 'fill-sky-400' : state === 'warn' ? 'fill-amber-400' : 'fill-red-500'} />}
        {hv && <line x1={x(hv.t)} x2={x(hv.t)} y1={pad.t} y2={H - pad.b} className="stroke-foreground/40" />}
        <text x={x(0)} y={H - 10} className="fill-muted-foreground text-[10px]">A</text>
        <text x={x(1)} y={H - 10} textAnchor="end" className="fill-muted-foreground text-[10px]">B · {fmtDist(p.distanceM)}</text>
      </svg>
      {hv && (
        <div className="pointer-events-none absolute right-3 top-3 rounded-lg border border-border bg-card/95 px-3 py-2 text-[11px] font-mono space-y-0.5 shadow-lg">
          <div>a {fmtDist(hv.distM)} de A</div>
          <div className="text-amber-400">suelo {hv.ground.toFixed(0)} m</div>
          <div className="text-cyan-300">línea de vista {hv.los.toFixed(0)} m</div>
          <div>Fresnel {hv.r1.toFixed(1)} m</div>
          <div className={hv.clearance >= 0.6 ? 'text-emerald-400' : hv.clearance >= 0 ? 'text-amber-400' : 'text-red-400'}>despeje {hv.clearance >= 1 ? '≥ 100' : Math.round(hv.clearance * 100)} %</div>
        </div>
      )}
    </div>
  )
}

export function TerrainProfilePage() {
  const [s, setS] = usePersistentState<State>('tools.terrain', DEFAULTS)
  const navigate = useNavigate()
  const { data: snapshot } = useQuery<TopologySnapshot>({
    queryKey: ['map-topology-snapshot'],
    queryFn: async () => (await api.get('/map/topology-snapshot')).data,
    staleTime: 60_000,
  })
  const nodes = useMemo(() => nodesFrom(snapshot), [snapshot])
  const nodeByKey = useMemo(() => new Map(nodes.map((n) => [n.key, n])), [nodes])
  const mapLinks = useMemo(
    () => (snapshot?.links ?? [])
      .map((l) => ({ link: l, a: nodeByKey.get(`${l.source_type}:${l.source_id}`), b: nodeByKey.get(`${l.target_type}:${l.target_id}`) }))
      .filter((x): x is { link: typeof x.link; a: Node; b: Node } => Boolean(x.a && x.b) && (x.link.kind === 'ptp' || x.link.kind === 'ap')),
    [snapshot, nodeByKey],
  )

  const valid = [s.a.lat, s.a.lng, s.b.lat, s.b.lng].every(Number.isFinite)
    && Math.abs(s.a.lat) <= 90 && Math.abs(s.b.lat) <= 90 && (s.a.lat !== s.b.lat || s.a.lng !== s.b.lng)
  const coords = useMemo(() => (valid ? sampleCoords(s.a, s.b) : []), [valid, s.a, s.b])
  const elev = useQuery<{ elevations: number[]; source: string }>({
    queryKey: ['tools-terrain-elevation', ...[s.a.lat, s.a.lng, s.b.lat, s.b.lng].map((v) => v.toFixed(5))],
    enabled: valid,
    queryFn: async () => (await api.post('/map/elevation', { points: coords })).data,
    staleTime: 10 * 60 * 1000,
    retry: 0,
  })
  const elevations = elev.data?.elevations?.length === SAMPLES ? elev.data.elevations : null
  const profile = useMemo(() => (elevations ? buildProfile(elevations, s.a, s.b, s.freqMhz) : null), [elevations, s.a, s.b, s.freqMhz])
  const flat = elev.data?.source === 'fallback' || (elevations ? elevations.every((e) => e === 0) : false)

  const sendToPtp = () => {
    if (!profile) return
    try {
      const current = JSON.parse(localStorage.getItem('tools.ptp') || '{}')
      localStorage.setItem('tools.ptp', JSON.stringify({ ...current, ...ptpHandoff(profile, s.a, s.b, s.freqMhz) }))
    } catch {
      /* sin almacenamiento: se abre igual la herramienta */
    }
    navigate('/tools/ptp')
  }

  const clearanceTone = !profile ? 'default' : profile.minClearance >= 0.6 ? 'good' : profile.minClearance >= 0 ? 'warn' : 'bad'

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Mountain}
        title="Perfil de terreno y Fresnel"
        description="Dibuja el terreno real entre dos puntos con la curvatura de la Tierra, la línea de vista y la zona de Fresnel, y dice si el enlace queda despejado y a qué altura poner las antenas."
        actions={profile && (
          <button type="button" onClick={sendToPtp} className="btn-secondary text-xs px-3 py-1.5">
            <RadioTower className="w-3.5 h-3.5" /> Calcular presupuesto PtP
          </button>
        )}
      />

      <div className="glass-card p-4 grid gap-3 md:grid-cols-[1fr_200px] items-end">
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Usar un enlace de radio del mapa</label>
          <select
            value=""
            onChange={(e) => {
              const found = mapLinks.find((x) => x.link.id === e.target.value)
              if (!found) return
              const freq = found.a.freqMhz || found.b.freqMhz
              setS((p) => ({
                ...p,
                a: { name: found.a.name, lat: found.a.lat, lng: found.a.lng, height: found.a.height },
                b: { name: found.b.name, lat: found.b.lat, lng: found.b.lng, height: found.b.height },
                freqMhz: freq || p.freqMhz,
              }))
            }}
            className="input-field text-sm"
            disabled={!mapLinks.length}
          >
            <option value="">{mapLinks.length ? `— ${mapLinks.length} enlaces de radio —` : 'No hay enlaces de radio con ubicación en el mapa'}</option>
            {mapLinks.map(({ link, a, b }) => <option key={link.id} value={link.id}>{link.label ? `${link.label}: ` : ''}{a.name} ↔ {b.name}</option>)}
          </select>
        </div>
        <NumberField label="Frecuencia" value={s.freqMhz} onChange={(v) => setS((p) => ({ ...p, freqMhz: v }))} suffix="MHz" min={100} />
      </div>

      <div className="grid gap-4 md:grid-cols-[1fr_auto_1fr] items-start">
        <EndpointEditor label="Extremo A" value={s.a} onChange={(a) => setS((p) => ({ ...p, a }))} nodes={nodes} />
        <button type="button" onClick={() => setS((p) => ({ ...p, a: p.b, b: p.a }))} className="btn-secondary self-center justify-center p-2" aria-label="Invertir extremos" title="Invertir extremos">
          <ArrowLeftRight className="w-4 h-4" />
        </button>
        <EndpointEditor label="Extremo B" value={s.b} onChange={(b) => setS((p) => ({ ...p, b }))} nodes={nodes} />
      </div>

      {!valid && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">Indica dos puntos distintos con coordenadas válidas.</p>}
      {elev.isError && <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">No se pudo obtener la elevación del terreno.</p>}
      {flat && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">No hay datos de elevación (servicio sin respuesta): el perfil se dibuja con terreno plano.</p>}

      {valid && !profile && elev.isFetching && (
        <div className="glass-card p-10 text-center text-sm text-muted-foreground flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Obteniendo la elevación del terreno…</div>
      )}

      {profile && (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <Stat label="Distancia" value={fmtDist(profile.distanceM)} hint={`Azimut A→B ${deg(bearing(s.a, s.b))} · B→A ${deg(bearing(s.b, s.a))}`} tone="accent" />
            <Stat label="Despeje mínimo" value={profile.minClearance >= 1 ? '≥ 100 %' : `${Math.round(profile.minClearance * 100)} %`} hint={profile.minClearance < 0 ? 'El terreno corta la línea de vista' : profile.minClearance < 0.6 ? 'Menos del 60 % recomendado' : 'Zona de Fresnel despejada'} tone={clearanceTone} />
            <Stat label="Punto crítico" value={profile.worst ? fmtDist(profile.worst.distM) : '—'} hint={profile.worst ? `desde A · suelo ${profile.worst.ground.toFixed(0)} m` : undefined} />
            <Stat label="Antenas necesarias" value={profile.minEqualHeight >= 300 ? '> 300 m' : `${profile.minEqualHeight.toFixed(1)} m`} hint="iguales en ambos extremos, para 60 % de Fresnel" tone={profile.minEqualHeight <= Math.max(s.a.height, s.b.height) ? 'good' : 'warn'} />
          </div>

          <div className="glass-card p-4 space-y-2">
            <ProfileChart p={profile} freqMhz={s.freqMhz} />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span><span className="text-cyan-300">—</span> línea de vista</span>
              <span>▭ 1.ª zona de Fresnel · ┄ 60 %</span>
              <span><span className="text-amber-600">▬</span> terreno + curvatura (k = 4/3)</span>
              <span>● punto más crítico</span>
              <span>Elevación: {elev.data?.source === 'cache' ? 'Open-Meteo (caché)' : elev.data?.source === 'fallback' ? 'sin datos' : 'Open-Meteo'} · {SAMPLES} muestras</span>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="glass-card p-4 text-xs space-y-1.5">
              <p className="text-sm font-semibold text-foreground mb-1">Extremo A · {s.a.name}</p>
              <div className="flex justify-between"><span className="text-muted-foreground">Suelo</span><span className="font-mono">{profile.startGround.toFixed(0)} m</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Antena</span><span className="font-mono">{profile.startAnt.toFixed(0)} m s. n. m.</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Azimut hacia B</span><span className="font-mono">{deg(bearing(s.a, s.b))}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Inclinación</span><span className="font-mono">{profile.tiltAB >= 0 ? '+' : ''}{profile.tiltAB.toFixed(2)}°</span></div>
            </div>
            <div className="glass-card p-4 text-xs space-y-1.5">
              <p className="text-sm font-semibold text-foreground mb-1">Extremo B · {s.b.name}</p>
              <div className="flex justify-between"><span className="text-muted-foreground">Suelo</span><span className="font-mono">{profile.endGround.toFixed(0)} m</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Antena</span><span className="font-mono">{profile.endAnt.toFixed(0)} m s. n. m.</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Azimut hacia A</span><span className="font-mono">{deg(bearing(s.b, s.a))}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Inclinación</span><span className="font-mono">{profile.tiltBA >= 0 ? '+' : ''}{profile.tiltBA.toFixed(2)}°</span></div>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            La elevación es del modelo de terreno (sin árboles ni edificios): deja margen extra en zonas con vegetación alta o construcciones.
          </p>
        </>
      )}
    </div>
  )
}
