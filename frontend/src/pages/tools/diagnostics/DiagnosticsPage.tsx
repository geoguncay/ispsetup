/**
 * DiagnosticsPage — ping, traceroute, Torch y estado de una IP ejecutados desde un router
 * MikroTik gestionado (endpoints /diagnostics/routers/{id}/...). Cada ejecución queda auditada.
 */
import { useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Stethoscope, Loader2, Play, Activity, Route, Radar, SearchCheck } from 'lucide-react'
import api from '@/services/api'
import { apiError } from '@/pages/services/format'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'

type Tab = 'ping' | 'traceroute' | 'torch' | 'ip'

interface RouterItem { id: string; name: string; ip: string; active: boolean }
interface PingReply { seq: number; host: string | null; size: number; ttl: number | null; rtt_ms: number | null; status: string }
interface PingResult { address: string; sent: number; received: number; loss_percent: number; min_ms: number | null; avg_ms: number | null; max_ms: number | null; replies: PingReply[] }
interface Hop { hop: number; address: string | null; loss_percent: number; sent: number; last_ms: number | null; avg_ms: number | null; best_ms: number | null; worst_ms: number | null; status: string | null }
interface TraceResult { address: string; hops: Hop[] }
interface Flow { src_address: string | null; dst_address: string | null; protocol: string | null; src_port: string | null; dst_port: string | null; tx_bps: number; rx_bps: number; peak_tx_bps: number; peak_rx_bps: number }
interface TorchResult { interface: string; seconds: number; ip_filter: string | null; total_flows: number; flows: Flow[]; timeline: { tx_bps: number; rx_bps: number }[]; avg_tx_bps: number; avg_rx_bps: number }
interface InterfaceItem { name: string; type: string | null; running: boolean; disabled: boolean; comment: string | null }
interface IpStatus {
  ip: string
  arp: { mac: string | null; interface: string | null; complete: boolean; dynamic: boolean }[]
  dhcp: { mac: string | null; host_name: string | null; status: string | null; server: string | null; expires_after: string | null; rate_limit: string | null }[]
  ppp: { name: string | null; service: string | null; caller_id: string | null; uptime: string | null }[]
  queues: { name: string | null; max_limit: string | null; rate: { up_bps: number; down_bps: number } | null; disabled: boolean; parent: string | null }[]
  address_lists: string[]
}

interface State {
  routerId: string
  pingAddress: string
  pingCount: number
  pingSize: number
  traceAddress: string
  maxHops: number
  torchInterface: string
  torchSeconds: number
  torchIp: string
  statusIp: string
}

const DEFAULTS: State = {
  routerId: '', pingAddress: '8.8.8.8', pingCount: 5, pingSize: 64, traceAddress: '8.8.8.8', maxHops: 20,
  torchInterface: '', torchSeconds: 5, torchIp: '', statusIp: '',
}

const TABS: { key: Tab; label: string; icon: typeof Activity }[] = [
  { key: 'ping', label: 'Ping', icon: Activity },
  { key: 'traceroute', label: 'Traceroute', icon: Route },
  { key: 'torch', label: 'Torch', icon: Radar },
  { key: 'ip', label: 'Estado de IP', icon: SearchCheck },
]

/** Las herramientas tardan lo que dura la prueba en el router (ping de 20 paquetes, traceroute). */
const LONG = { timeout: 90_000 }

const ms = (v: number | null) => (v == null ? '—' : `${v < 10 ? v.toFixed(2) : v.toFixed(1)} ms`)
const bps = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)} Mbps` : v >= 1e3 ? `${(v / 1e3).toFixed(1)} kbps` : `${v} bps`)

function TextInput({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} className="input-field font-mono text-sm" />
    </div>
  )
}

function RunButton({ pending, disabled, onClick, label = 'Ejecutar' }: { pending: boolean; disabled?: boolean; onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={pending || disabled} className="btn-primary text-sm px-4 py-2 disabled:opacity-50">
      {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
      {pending ? 'Ejecutando en el router…' : label}
    </button>
  )
}

function ErrorBox({ error }: { error: unknown }) {
  return <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">{apiError(error, 'No se pudo ejecutar en el router.')}</p>
}

function Card({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="glass-card p-4 space-y-2">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {children}
    </div>
  )
}

function RttBars({ replies }: { replies: PingReply[] }) {
  const max = Math.max(...replies.map((r) => r.rtt_ms ?? 0), 1)
  return (
    <div className="flex h-24 items-end gap-1">
      {replies.map((r) => (
        <div key={r.seq} className="flex-1 flex flex-col items-center justify-end h-full" title={`#${r.seq}: ${r.rtt_ms == null ? r.status : ms(r.rtt_ms)}`}>
          {r.rtt_ms == null ? (
            <div className="w-full h-full rounded-sm bg-red-500/20 border border-red-500/40" />
          ) : (
            <div className="w-full rounded-sm bg-cyan-400/70" style={{ height: `${Math.max(4, (r.rtt_ms / max) * 100)}%` }} />
          )}
        </div>
      ))}
    </div>
  )
}

function PingPanel({ routerId, s, set }: PanelProps) {
  const run = useMutation({
    mutationFn: async (): Promise<PingResult> =>
      (await api.post(`/diagnostics/routers/${routerId}/ping`, { address: s.pingAddress.trim(), count: s.pingCount, size: s.pingSize }, LONG)).data,
  })
  const r = run.data
  return (
    <div className="space-y-4">
      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[1fr_120px_120px_auto] items-end">
        <TextInput label="Destino (IP o dominio)" value={s.pingAddress} onChange={(v) => set('pingAddress', v)} placeholder="8.8.8.8" />
        <NumberField label="Paquetes" value={s.pingCount} onChange={(v) => set('pingCount', Math.min(20, Math.max(1, Math.round(v))))} min={1} step={1} />
        <NumberField label="Tamaño" value={s.pingSize} onChange={(v) => set('pingSize', v)} suffix="B" min={28} step={1} />
        <RunButton pending={run.isPending} disabled={!routerId || !s.pingAddress.trim()} onClick={() => run.mutate()} />
      </div>
      {run.isError && <ErrorBox error={run.error} />}
      {r && (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <Stat label="Pérdida" value={`${r.loss_percent} %`} hint={`${r.received} de ${r.sent} respuestas`} tone={r.loss_percent === 0 ? 'good' : r.loss_percent < 20 ? 'warn' : 'bad'} />
            <Stat label="Mínimo" value={ms(r.min_ms)} />
            <Stat label="Promedio" value={ms(r.avg_ms)} tone={r.avg_ms == null ? 'default' : r.avg_ms < 50 ? 'good' : r.avg_ms < 150 ? 'warn' : 'bad'} />
            <Stat label="Máximo" value={ms(r.max_ms)} hint={r.min_ms != null && r.max_ms != null ? `variación ${ms(r.max_ms - r.min_ms)}` : undefined} />
          </div>
          <Card title={`Respuestas de ${r.address}`}>
            <RttBars replies={r.replies} />
            <table className="w-full text-xs font-mono">
              <thead className="text-muted-foreground"><tr><th className="text-left py-1">#</th><th className="text-left">Host</th><th className="text-right">Tamaño</th><th className="text-right">TTL</th><th className="text-right">Tiempo</th></tr></thead>
              <tbody>
                {r.replies.map((p) => (
                  <tr key={p.seq} className="border-t border-border/30">
                    <td className="py-1">{p.seq}</td><td>{p.host ?? '—'}</td><td className="text-right">{p.size}</td><td className="text-right">{p.ttl ?? '—'}</td>
                    <td className={`text-right ${p.rtt_ms == null ? 'text-red-400' : ''}`}>{p.rtt_ms == null ? p.status : ms(p.rtt_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  )
}

function TracePanel({ routerId, s, set }: PanelProps) {
  const run = useMutation({
    mutationFn: async (): Promise<TraceResult> =>
      (await api.post(`/diagnostics/routers/${routerId}/traceroute`, { address: s.traceAddress.trim(), max_hops: s.maxHops }, LONG)).data,
  })
  const r = run.data
  return (
    <div className="space-y-4">
      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[1fr_140px_auto] items-end">
        <TextInput label="Destino (IP o dominio)" value={s.traceAddress} onChange={(v) => set('traceAddress', v)} placeholder="8.8.8.8" />
        <NumberField label="Saltos máx." value={s.maxHops} onChange={(v) => set('maxHops', Math.min(30, Math.max(1, Math.round(v))))} min={1} step={1} />
        <RunButton pending={run.isPending} disabled={!routerId || !s.traceAddress.trim()} onClick={() => run.mutate()} />
      </div>
      {run.isError && <ErrorBox error={run.error} />}
      {r && (
        <Card title={`Ruta hacia ${r.address} · ${r.hops.length} saltos`}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono">
              <thead className="text-muted-foreground"><tr><th className="text-left py-1">Salto</th><th className="text-left">Dirección</th><th className="text-right">Pérdida</th><th className="text-right">Último</th><th className="text-right">Prom.</th><th className="text-right">Mejor</th><th className="text-right">Peor</th></tr></thead>
              <tbody>
                {r.hops.map((h) => (
                  <tr key={h.hop} className="border-t border-border/30">
                    <td className="py-1">{h.hop}</td>
                    <td>{h.address ?? <span className="text-muted-foreground">* sin respuesta</span>}</td>
                    <td className={`text-right ${h.loss_percent === 0 ? 'text-emerald-400' : h.loss_percent < 100 ? 'text-amber-400' : 'text-red-400'}`}>{h.loss_percent} %</td>
                    <td className="text-right">{ms(h.last_ms)}</td><td className="text-right">{ms(h.avg_ms)}</td><td className="text-right">{ms(h.best_ms)}</td><td className="text-right">{ms(h.worst_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground">Un salto sin respuesta en medio no siempre es un problema: muchos routers no contestan traceroute. Importa si la pérdida sigue hasta el destino.</p>
        </Card>
      )}
    </div>
  )
}

function Timeline({ points }: { points: { tx_bps: number; rx_bps: number }[] }) {
  if (points.length < 2) return null
  const W = 600
  const H = 90
  const max = Math.max(...points.flatMap((p) => [p.tx_bps, p.rx_bps]), 1)
  const path = (key: 'tx_bps' | 'rx_bps') => points.map((p, i) => `${i ? 'L' : 'M'}${(i / (points.length - 1)) * W},${H - (p[key] / max) * (H - 6)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-24" preserveAspectRatio="none" role="img" aria-label="Tráfico por segundo">
      <path d={path('rx_bps')} fill="none" strokeWidth={2} className="stroke-cyan-400" vectorEffect="non-scaling-stroke" />
      <path d={path('tx_bps')} fill="none" strokeWidth={2} className="stroke-violet-400" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function TorchPanel({ routerId, s, set }: PanelProps) {
  const interfaces = useQuery({
    queryKey: ['diagnostics-interfaces', routerId],
    enabled: Boolean(routerId),
    queryFn: async (): Promise<InterfaceItem[]> => (await api.get(`/diagnostics/routers/${routerId}/interfaces`)).data,
    retry: 0,
    staleTime: 60_000,
  })
  const run = useMutation({
    mutationFn: async (): Promise<TorchResult> =>
      (await api.post(`/diagnostics/routers/${routerId}/torch`, { interface: iface, seconds: s.torchSeconds, ip: s.torchIp.trim() || null }, LONG)).data,
  })
  const r = run.data
  const list = interfaces.data ?? []
  // Si se cambió de router, la interfaz guardada puede no existir en este.
  const iface = list.some((i) => i.name === s.torchInterface) ? s.torchInterface : ''
  return (
    <div className="space-y-4">
      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[1fr_1fr_120px_auto] items-end">
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Interfaz</label>
          <select value={iface} onChange={(e) => set('torchInterface', e.target.value)} className="input-field text-sm font-mono" disabled={interfaces.isLoading}>
            <option value="">{interfaces.isLoading ? 'Cargando…' : '— Elegir interfaz —'}</option>
            {list.filter((i) => !i.disabled).map((i) => (
              <option key={i.name} value={i.name}>{i.name}{i.type ? ` · ${i.type}` : ''}{i.running ? '' : ' (caída)'}{i.comment ? ` — ${i.comment}` : ''}</option>
            ))}
          </select>
        </div>
        <TextInput label="Filtrar por IP (opcional)" value={s.torchIp} onChange={(v) => set('torchIp', v)} placeholder="IP del cliente" />
        <NumberField label="Duración" value={s.torchSeconds} onChange={(v) => set('torchSeconds', Math.min(10, Math.max(1, Math.round(v))))} suffix="s" min={1} step={1} />
        <RunButton pending={run.isPending} disabled={!routerId || !iface} onClick={() => run.mutate()} />
      </div>
      {interfaces.isError && <ErrorBox error={interfaces.error} />}
      {run.isError && <ErrorBox error={run.error} />}
      {r && (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-3 gap-3">
            <Stat label="Entra al router (rx)" value={bps(r.avg_rx_bps)} hint="promedio" tone="accent" />
            <Stat label="Sale del router (tx)" value={bps(r.avg_tx_bps)} hint="promedio" />
            <Stat label="Flujos" value={r.total_flows} hint={r.total_flows > r.flows.length ? `se muestran ${r.flows.length}` : `${r.seconds} s en ${r.interface}`} />
          </div>
          <Card title={<span className="flex items-center gap-3">Tráfico por segundo <span className="text-[11px] font-normal text-cyan-400">— rx</span><span className="text-[11px] font-normal text-violet-400">— tx</span></span>}>
            <Timeline points={r.timeline} />
          </Card>
          <Card title="Flujos con más tráfico">
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono">
                <thead className="text-muted-foreground"><tr><th className="text-left py-1">Origen</th><th className="text-left">Destino</th><th className="text-left">Proto</th><th className="text-right">rx prom.</th><th className="text-right">tx prom.</th><th className="text-right">rx pico</th></tr></thead>
                <tbody>
                  {r.flows.map((f, i) => (
                    <tr key={i} className="border-t border-border/30">
                      <td className="py-1">{f.src_address}{f.src_port ? `:${f.src_port}` : ''}</td>
                      <td>{f.dst_address}{f.dst_port ? `:${f.dst_port}` : ''}</td>
                      <td>{f.protocol ?? '—'}</td>
                      <td className="text-right">{bps(f.rx_bps)}</td><td className="text-right">{bps(f.tx_bps)}</td><td className="text-right">{bps(f.peak_rx_bps)}</td>
                    </tr>
                  ))}
                  {r.flows.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-muted-foreground">Sin tráfico en la captura.</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}

function Section({ title, empty, children }: { title: string; empty: boolean; children: ReactNode }) {
  return (
    <div className="glass-card p-4 space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</p>
      {empty ? <p className="text-xs text-muted-foreground">No aparece.</p> : children}
    </div>
  )
}

function Kv({ k, v }: { k: string; v: ReactNode }) {
  return <div className="flex justify-between gap-3 text-xs"><span className="text-muted-foreground">{k}</span><span className="font-mono text-foreground text-right">{v ?? '—'}</span></div>
}

function IpPanel({ routerId, s, set }: PanelProps) {
  const run = useMutation({
    mutationFn: async (): Promise<IpStatus> => (await api.post(`/diagnostics/routers/${routerId}/ip-status`, { ip: s.statusIp.trim() }, LONG)).data,
  })
  const r = run.data
  return (
    <div className="space-y-4">
      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[1fr_auto] items-end">
        <TextInput label="IP del cliente" value={s.statusIp} onChange={(v) => set('statusIp', v)} placeholder="10.10.0.10" />
        <RunButton pending={run.isPending} disabled={!routerId || !s.statusIp.trim()} onClick={() => run.mutate()} label="Consultar" />
      </div>
      {run.isError && <ErrorBox error={run.error} />}
      {r && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <Section title="ARP" empty={!r.arp.length}>
            {r.arp.map((a, i) => (
              <div key={i} className="space-y-1"><Kv k="MAC" v={a.mac} /><Kv k="Interfaz" v={a.interface} /><Kv k="Estado" v={a.complete ? <span className="text-emerald-400">completo</span> : <span className="text-amber-400">incompleto</span>} /></div>
            ))}
          </Section>
          <Section title="DHCP" empty={!r.dhcp.length}>
            {r.dhcp.map((d, i) => (
              <div key={i} className="space-y-1"><Kv k="MAC" v={d.mac} /><Kv k="Equipo" v={d.host_name} /><Kv k="Estado" v={d.status} /><Kv k="Servidor" v={d.server} /><Kv k="Vence en" v={d.expires_after} /></div>
            ))}
          </Section>
          <Section title="Sesión PPPoE" empty={!r.ppp.length}>
            {r.ppp.map((p, i) => (
              <div key={i} className="space-y-1"><Kv k="Usuario" v={p.name} /><Kv k="Servicio" v={p.service} /><Kv k="MAC / Caller ID" v={p.caller_id} /><Kv k="Conectado hace" v={p.uptime} /></div>
            ))}
          </Section>
          <Section title="Cola simple" empty={!r.queues.length}>
            {r.queues.map((q, i) => (
              <div key={i} className="space-y-1">
                <Kv k="Nombre" v={q.name} /><Kv k="Límite (sub/baj)" v={q.max_limit} />
                <Kv k="Ahora ↓" v={q.rate ? bps(q.rate.down_bps) : '—'} /><Kv k="Ahora ↑" v={q.rate ? bps(q.rate.up_bps) : '—'} />
                {q.disabled && <Kv k="Estado" v={<span className="text-amber-400">desactivada</span>} />}
              </div>
            ))}
          </Section>
          <Section title="Address-lists" empty={!r.address_lists.length}>
            <div className="flex flex-wrap gap-1.5">
              {r.address_lists.map((l) => (
                <span key={l} className={`rounded-full border px-2 py-0.5 text-[11px] font-mono ${/suspend|moros|corte/i.test(l) ? 'border-red-500/40 bg-red-500/10 text-red-300' : 'border-border/60 text-foreground'}`}>{l}</span>
              ))}
            </div>
          </Section>
        </div>
      )}
    </div>
  )
}

interface PanelProps {
  routerId: string
  s: State
  set: <K extends keyof State>(key: K, value: State[K]) => void
}

export function DiagnosticsPage() {
  const [s, setS] = usePersistentState<State>('tools.diagnostics', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const [tab, setTab] = useState<Tab>('ping')
  const { data: routers = [], isLoading } = useQuery({
    queryKey: ['routers'],
    queryFn: async (): Promise<RouterItem[]> => (await api.get('/routers')).data,
  })
  const active = routers.filter((r) => r.active)
  const routerId = active.some((r) => r.id === s.routerId) ? s.routerId : active[0]?.id ?? ''
  const props = { routerId, s, set }

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Stethoscope}
        title="Diagnóstico remoto"
        description="Ejecuta ping, traceroute y Torch desde un router MikroTik gestionado, y consulta dónde aparece la IP de un cliente (ARP, DHCP, PPPoE, cola y listas). Cada ejecución queda en la auditoría."
      />

      <div className="glass-card p-4 grid gap-3 sm:grid-cols-[minmax(0,360px)_1fr] items-end">
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Router desde el que se ejecuta</label>
          <select value={routerId} onChange={(e) => set('routerId', e.target.value)} className="input-field text-sm" disabled={isLoading || !active.length}>
            {isLoading && <option>Cargando…</option>}
            {!isLoading && !active.length && <option value="">No hay routers activos</option>}
            {active.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.ip}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" onClick={() => setTab(key)} className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm ${tab === key ? 'border-brand-500/60 bg-brand-500/15 text-foreground' : 'border-border/50 text-muted-foreground hover:text-foreground'}`}>
              <Icon className="w-4 h-4" /> {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'ping' && <PingPanel {...props} />}
      {tab === 'traceroute' && <TracePanel {...props} />}
      {tab === 'torch' && <TorchPanel {...props} />}
      {tab === 'ip' && <IpPanel {...props} />}
    </div>
  )
}
