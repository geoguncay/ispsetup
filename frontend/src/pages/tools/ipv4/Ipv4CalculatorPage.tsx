/**
 * Ipv4CalculatorPage — calculadora de subredes IPv4 y dimensionamiento de CGNAT determinístico,
 * con el script de RouterOS y la búsqueda inversa (IP pública + puerto → cliente).
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Binary, Search } from 'lucide-react'
import { CodeBlock, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import {
  CLIENTS_PER_IP_OPTIONS, PORT_FIRST, PORT_POOL, cgnatScript, ipToString, lookupPrivate, lookupPublic,
  parseCidr, parseIp, planCgnat, splitSubnets, subnetInfo,
} from './ipv4'

interface State {
  cidr: string
  splitPrefix: number
  publicCidr: string
  privateCidr: string
  clientsPerIp: number
  lookupPrivate: string
  lookupPublicIp: string
  lookupPort: string
}

const DEFAULTS: State = {
  cidr: '192.168.10.0/24',
  splitPrefix: 26,
  publicCidr: '203.0.113.0/29',
  privateCidr: '100.64.0.0/22',
  clientsPerIp: 64,
  lookupPrivate: '100.64.0.70',
  lookupPublicIp: '203.0.113.2',
  lookupPort: '20000',
}

const cidrStr = (ip: number, prefix: number) => `${ipToString(ip)}/${prefix}`

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/30 py-1.5 last:border-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-sm text-foreground text-right">{value}</span>
    </div>
  )
}

function TextField({ label, value, onChange, error, placeholder }: {
  label: string
  value: string
  onChange: (v: string) => void
  error?: string | null
  placeholder?: string
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="input-field font-mono text-sm" spellCheck={false} />
      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  )
}

function SubnetTab({ s, set }: { s: State; set: <K extends keyof State>(k: K, v: State[K]) => void }) {
  const parsed = parseCidr(s.cidr)
  const info = parsed ? subnetInfo(parsed.ip, parsed.prefix) : null
  // El prefijo para dividir tiene que ser mayor que el de la red (si cambió la red, se ajusta).
  const splitPrefix = info ? Math.min(32, Math.max(s.splitPrefix, info.prefix + 1)) : s.splitPrefix
  const split = info && info.prefix < 32 ? splitSubnets(info.network, info.prefix, splitPrefix, 256) : null
  const prefixes = info ? Array.from({ length: 32 - info.prefix }, (_, i) => info.prefix + i + 1) : []

  return (
    <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
      <div className="glass-card p-4 space-y-3 h-fit">
        <TextField
          label="Dirección y máscara"
          value={s.cidr}
          onChange={(v) => set('cidr', v)}
          placeholder="192.168.10.0/24 o 192.168.10.0 255.255.255.0"
          error={parsed ? null : 'Escribe una IP con /prefijo o con máscara.'}
        />
        {info && (
          <div>
            <Row label="Tipo" value={info.type} />
            <Row label="Red" value={cidrStr(info.network, info.prefix)} />
            <Row label="Máscara" value={ipToString(info.mask)} />
            <Row label="Wildcard" value={ipToString(info.wildcard)} />
            <Row label="Primer host" value={ipToString(info.firstHost)} />
            <Row label="Último host" value={ipToString(info.lastHost)} />
            <Row label="Broadcast" value={info.prefix >= 31 ? '—' : ipToString(info.broadcast)} />
            <Row label="Hosts utilizables" value={info.usableHosts.toLocaleString('es')} />
            <Row label="Direcciones totales" value={info.size.toLocaleString('es')} />
          </div>
        )}
        {info && info.prefix === 31 && <p className="text-[11px] text-muted-foreground">/31: enlace punto a punto (RFC 3021), las dos direcciones son utilizables.</p>}
      </div>

      <div className="glass-card p-4 space-y-3 min-w-0">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <p className="text-sm font-semibold text-foreground">Dividir en subredes</p>
          {info && (
            <select value={splitPrefix} onChange={(e) => set('splitPrefix', Number(e.target.value))} className="input-field text-sm font-mono w-auto">
              {prefixes.map((p) => (
                <option key={p} value={p}>/{p} · {2 ** (p - info.prefix)} subredes · {p >= 31 ? 2 ** (32 - p) : 2 ** (32 - p) - 2} hosts c/u</option>
              ))}
            </select>
          )}
        </div>
        {split && split.subnets.length > 0 ? (
          <>
            <div className="max-h-[480px] overflow-auto rounded-lg border border-border/40">
              <table className="w-full text-xs font-mono">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  <tr><th className="text-left p-2">#</th><th className="text-left p-2">Red</th><th className="text-left p-2">Rango de hosts</th><th className="text-left p-2">Broadcast</th></tr>
                </thead>
                <tbody>
                  {split.subnets.map((n, i) => (
                    <tr key={n.network} className="border-t border-border/30">
                      <td className="p-2 text-muted-foreground">{i + 1}</td>
                      <td className="p-2">{cidrStr(n.network, n.prefix)}</td>
                      <td className="p-2">{ipToString(n.firstHost)} – {ipToString(n.lastHost)}</td>
                      <td className="p-2">{n.prefix >= 31 ? '—' : ipToString(n.broadcast)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {split.total > split.subnets.length && (
              <p className="text-[11px] text-muted-foreground">Se muestran las primeras {split.subnets.length} de {split.total.toLocaleString('es')} subredes.</p>
            )}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{info?.prefix === 32 ? 'Una /32 no se puede dividir.' : 'Escribe una red válida.'}</p>
        )}
      </div>
    </div>
  )
}

function CgnatTab({ s, set }: { s: State; set: <K extends keyof State>(k: K, v: State[K]) => void }) {
  const pub = parseCidr(s.publicCidr)
  const priv = parseCidr(s.privateCidr)
  const plan = useMemo(
    () => (pub && priv ? planCgnat(subnetInfo(pub.ip, pub.prefix), subnetInfo(priv.ip, priv.prefix), s.clientsPerIp) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.publicCidr, s.privateCidr, s.clientsPerIp],
  )
  const script = useMemo(() => (plan && plan.clients > 0 ? cgnatScript(plan) : ''), [plan])
  const [showScript, setShowScript] = useState(false)

  const privIp = parseIp(s.lookupPrivate)
  const pubIp = parseIp(s.lookupPublicIp)
  const port = Number(s.lookupPort)
  const fwd = plan && privIp !== null ? lookupPrivate(plan, privIp) : null
  const rev = plan && pubIp !== null && Number.isInteger(port) ? lookupPublic(plan, pubIp, port) : null

  return (
    <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
      <div className="glass-card p-4 space-y-3 h-fit">
        <TextField label="Bloque público" value={s.publicCidr} onChange={(v) => set('publicCidr', v)} error={pub ? null : 'CIDR no válido'} placeholder="203.0.113.0/29" />
        <TextField label="Bloque privado de clientes" value={s.privateCidr} onChange={(v) => set('privateCidr', v)} error={priv ? null : 'CIDR no válido'} placeholder="100.64.0.0/22" />
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Clientes por IP pública</label>
          <select value={s.clientsPerIp} onChange={(e) => set('clientsPerIp', Number(e.target.value))} className="input-field text-sm font-mono">
            {CLIENTS_PER_IP_OPTIONS.map((n) => (
              <option key={n} value={n}>{n} clientes · {Math.floor(PORT_POOL / n).toLocaleString('es')} puertos c/u</option>
            ))}
          </select>
          <p className="text-[10px] text-muted-foreground mt-1">
            Puertos {PORT_FIRST}–65535 repartidos en partes iguales. Menos de 1.000 puertos por cliente puede dar problemas con juegos, P2P o muchas pestañas.
          </p>
        </div>
        {pub && priv && subnetInfo(priv.ip, priv.prefix).type !== 'CGNAT (RFC 6598)' && subnetInfo(priv.ip, priv.prefix).type !== 'Privada (RFC 1918)' && (
          <p className="text-[11px] text-amber-400">El bloque de clientes no es privado: lo normal es 100.64.0.0/10 (RFC 6598).</p>
        )}
      </div>

      {plan && (
        <div className="space-y-4 min-w-0">
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <Stat label="IPs públicas" value={plan.publicIps} hint={`${cidrStr(plan.publicNet.network, plan.publicNet.prefix)} sin red ni broadcast`} tone="accent" />
            <Stat label="Clientes atendidos" value={plan.clients.toLocaleString('es')} hint={`Capacidad pública ${plan.publicCapacity.toLocaleString('es')} · privado ${plan.privateNet.size.toLocaleString('es')}`} tone={plan.clients < plan.privateNet.size ? 'warn' : 'good'} />
            <Stat label="Puertos por cliente" value={plan.portsPerClient.toLocaleString('es')} tone={plan.portsPerClient < 1000 ? 'warn' : 'good'} />
            <Stat label="Reglas NAT" value={plan.ruleCount.toLocaleString('es')} hint="en cadenas por IP pública" />
          </div>
          {plan.clients < plan.privateNet.size && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
              Las IPs públicas alcanzan para {plan.clients.toLocaleString('es')} de las {plan.privateNet.size.toLocaleString('es')} direcciones del bloque privado.
              Las demás no tendrán salida: agrega IPs públicas o sube los clientes por IP.
            </p>
          )}

          <div className="glass-card p-4 space-y-3">
            <p className="text-sm font-semibold text-foreground flex items-center gap-2"><Search className="w-4 h-4 text-cyan-400" />Búsqueda de cliente</p>
            <p className="text-[11px] text-muted-foreground">Como el reparto es fijo, se sabe qué cliente usó una IP pública y un puerto sin guardar registros de NAT.</p>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <TextField label="IP privada del cliente" value={s.lookupPrivate} onChange={(v) => set('lookupPrivate', v)} />
                <p className="text-xs font-mono">
                  {fwd ? <>Sale por <span className="text-cyan-400">{ipToString(fwd.publicIp)}</span> puertos <span className="text-cyan-400">{fwd.ports[0]}–{fwd.ports[1]}</span></>
                    : <span className="text-muted-foreground">Fuera del bloque atendido.</span>}
                </p>
              </div>
              <div className="space-y-2">
                <div className="grid grid-cols-[1fr_100px] gap-2">
                  <TextField label="IP pública" value={s.lookupPublicIp} onChange={(v) => set('lookupPublicIp', v)} />
                  <TextField label="Puerto" value={s.lookupPort} onChange={(v) => set('lookupPort', v)} />
                </div>
                <p className="text-xs font-mono">
                  {rev ? <>Cliente <span className="text-cyan-400">{ipToString(rev.privateIp)}</span> (puertos {rev.ports[0]}–{rev.ports[1]})</>
                    : <span className="text-muted-foreground">No corresponde a ningún cliente.</span>}
                </p>
              </div>
            </div>
          </div>

          {plan.clients > 0 && (
            <div className="glass-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-foreground">Script RouterOS</p>
                <button type="button" onClick={() => setShowScript((v) => !v)} className="btn-secondary text-xs px-2.5 py-1.5">
                  {showScript ? 'Ocultar' : 'Ver script'}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Reglas srcnat con salto a una cadena por IP pública, para que el router no evalúe todas las reglas en cada conexión.
                Revísalo antes de pegarlo en un router en producción.
              </p>
              {showScript && <CodeBlock code={script} filename="cgnat.rsc" />}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function Ipv4CalculatorPage() {
  const [s, setS] = usePersistentState<State>('tools.ipv4', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const [tab, setTab] = useState<'subnet' | 'cgnat'>('subnet')

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Binary}
        title="Calculadora IPv4 / CGNAT"
        description="Calcula subredes y divide bloques de direcciones. Dimensiona un CGNAT determinístico: cuántos clientes caben por IP pública, cuántos puertos recibe cada uno y el script para MikroTik."
      />
      <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-sm">
        {([['subnet', 'Subredes'], ['cgnat', 'CGNAT']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)} className={`px-4 py-1.5 ${tab === key ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'subnet' ? <SubnetTab s={s} set={set} /> : <CgnatTab s={s} set={set} />}
    </div>
  )
}
