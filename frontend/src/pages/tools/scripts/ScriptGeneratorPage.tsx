/**
 * ScriptGeneratorPage — genera comandos RouterOS (colas simples, PPPoE, PCQ y suspensión) a partir
 * de un plan o de valores manuales, listos para copiar o descargar como .rsc.
 */
import { useState, type ReactNode } from 'react'
import { Terminal, ListOrdered, KeyRound, Layers, Ban } from 'lucide-react'
import { CodeBlock, NumberField, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { planDownKbps, planHasBurst, planUpKbps, usePlans } from '../usePlans'
import { pcqScript, pppoeScript, simpleQueueScript, suspensionScript, type SpeedSpec } from './scripts'

type Kind = 'queue' | 'pppoe' | 'pcq' | 'suspension'

const KINDS: { key: Kind; label: string; icon: typeof Terminal; hint: string }[] = [
  { key: 'queue', label: 'Colas simples', icon: ListOrdered, hint: 'Una cola por cliente de IP fija, con ráfaga y cola padre opcionales.' },
  { key: 'pppoe', label: 'Perfil PPPoE', icon: KeyRound, hint: 'Pool, perfil con rate-limit del plan y usuarios (secrets).' },
  { key: 'pcq', label: 'PCQ por plan', icon: Layers, hint: 'Tipos PCQ, marcado por address-list y queue tree: reparto equitativo por IP.' },
  { key: 'suspension', label: 'Suspensión', icon: Ban, hint: 'Lista de suspendidos, regla de corte y página de aviso opcional.' },
]

interface State {
  kind: Kind
  planName: string
  upMbps: number
  downMbps: number
  burstOn: boolean
  burstLimitUp: number
  burstLimitDown: number
  burstThresholdUp: number
  burstThresholdDown: number
  burstTime: number
  // Colas simples
  targets: string
  namePrefix: string
  parent: string
  // PPPoE
  localAddress: string
  poolName: string
  poolRanges: string
  dns: string
  onlyOne: boolean
  // PCQ
  pcqAddresses: string
  totalUpMbps: number
  totalDownMbps: number
  // Suspensión
  suspendList: string
  suspendAddresses: string
  allowDns: boolean
  noticeUrl: string
}

const DEFAULTS: State = {
  kind: 'queue',
  planName: 'Plan 20M',
  upMbps: 10,
  downMbps: 20,
  burstOn: false,
  burstLimitUp: 20,
  burstLimitDown: 40,
  burstThresholdUp: 5,
  burstThresholdDown: 10,
  burstTime: 16,
  targets: '10.10.0.10 Juan Perez\n10.10.0.11 Maria Lopez',
  namePrefix: 'cliente-',
  parent: '',
  localAddress: '10.20.0.1',
  poolName: 'pool-pppoe',
  poolRanges: '10.20.0.2-10.20.3.254',
  dns: '8.8.8.8,1.1.1.1',
  onlyOne: true,
  pcqAddresses: '',
  totalUpMbps: 0,
  totalDownMbps: 0,
  suspendList: 'suspendidos',
  suspendAddresses: '',
  allowDns: true,
  noticeUrl: '',
}

const slug = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'plan'

function Text({ label, value, onChange, placeholder, hint, mono = true }: {
  label: ReactNode
  value: string
  onChange: (v: string) => void
  placeholder?: string
  hint?: ReactNode
  mono?: boolean
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} className={`input-field text-sm ${mono ? 'font-mono' : ''}`} />
      {hint && <p className="text-[10px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  )
}

function Area({ label, value, onChange, placeholder, hint }: {
  label: ReactNode
  value: string
  onChange: (v: string) => void
  placeholder?: string
  hint?: ReactNode
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={5} spellCheck={false} className="input-field font-mono text-xs" />
      {hint && <p className="text-[10px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  )
}

function Toggle({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

export function ScriptGeneratorPage() {
  const [s, setS] = usePersistentState<State>('tools.scripts', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const { data: plans = [] } = usePlans()
  // Los usuarios PPPoE llevan contraseñas: solo en memoria, no se guardan en el navegador.
  const [secrets, setSecrets] = useState('')

  const loadPlan = (id: string) => {
    const plan = plans.find((p) => p.id === id)
    if (!plan) return
    const burst = planHasBurst(plan)
    setS((p) => ({
      ...p,
      planName: plan.name,
      upMbps: planUpKbps(plan) / 1000,
      downMbps: planDownKbps(plan) / 1000,
      burstOn: burst,
      ...(burst ? {
        burstLimitUp: plan.burst_limit_up_kbps! / 1000,
        burstLimitDown: plan.burst_limit_down_kbps! / 1000,
        burstThresholdUp: plan.burst_threshold_up_kbps! / 1000,
        burstThresholdDown: plan.burst_threshold_down_kbps! / 1000,
        burstTime: plan.burst_time_seconds!,
      } : {}),
    }))
  }

  const speed: SpeedSpec = {
    upKbps: s.upMbps * 1000,
    downKbps: s.downMbps * 1000,
    burst: s.burstOn ? {
      limitUp: s.burstLimitUp * 1000,
      limitDown: s.burstLimitDown * 1000,
      thresholdUp: s.burstThresholdUp * 1000,
      thresholdDown: s.burstThresholdDown * 1000,
      time: s.burstTime,
    } : null,
  }

  const warnings: string[] = []
  if (s.kind !== 'suspension') {
    if (speed.upKbps <= 0 || speed.downKbps <= 0) warnings.push('Indica la velocidad de subida y de descarga.')
    if (speed.burst) {
      const b = speed.burst
      if (b.limitUp <= speed.upKbps || b.limitDown <= speed.downKbps) warnings.push('La velocidad de ráfaga debe ser mayor que la del plan.')
      if (b.thresholdUp > speed.upKbps || b.thresholdDown > speed.downKbps) warnings.push('El umbral de ráfaga no puede superar la velocidad del plan.')
      if (b.time <= 0) warnings.push('El tiempo de ráfaga debe ser mayor que 0.')
    }
  }

  const base = slug(s.planName)
  const script =
    s.kind === 'queue'
      ? simpleQueueScript({ speed, targets: s.targets, namePrefix: s.namePrefix, comment: s.planName, parent: s.parent })
      : s.kind === 'pppoe'
        ? pppoeScript({ speed, profileName: s.planName, localAddress: s.localAddress, poolName: s.poolName, poolRanges: s.poolRanges, dns: s.dns, onlyOne: s.onlyOne, secrets })
        : s.kind === 'pcq'
          ? pcqScript({ speed, baseName: base, addressList: base, addresses: s.pcqAddresses, totalUpKbps: s.totalUpMbps * 1000, totalDownKbps: s.totalDownMbps * 1000 })
          : suspensionScript({ listName: s.suspendList, addresses: s.suspendAddresses, allowDns: s.allowDns, noticeUrl: s.noticeUrl })

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Terminal}
        title="Generador de scripts MikroTik"
        description="Arma los comandos de RouterOS a partir de un plan o de valores manuales, con el mismo formato que usa el sistema al sincronizar. Útil para soporte y para routers que el sistema no gestiona."
      />

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {KINDS.map(({ key, label, icon: Icon, hint }) => (
          <button
            key={key}
            type="button"
            onClick={() => set('kind', key)}
            className={`rounded-xl border p-3 text-left transition-colors ${s.kind === key ? 'border-brand-500/60 bg-brand-500/10' : 'border-border/50 hover:bg-secondary/30'}`}
          >
            <p className="text-sm font-semibold text-foreground flex items-center gap-2"><Icon className="w-4 h-4 text-cyan-400" />{label}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
        <div className="glass-card p-4 space-y-4 h-fit">
          {s.kind !== 'suspension' && (
            <>
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Cargar desde un plan</label>
                <select value="" onChange={(e) => loadPlan(e.target.value)} className="input-field text-sm">
                  <option value="">— Elegir plan —</option>
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <Text label={s.kind === 'pppoe' ? 'Nombre del perfil' : 'Nombre del plan'} value={s.planName} onChange={(v) => set('planName', v)} mono={false}
                hint={s.kind === 'pcq' ? <>Nombre de tipos, marcas y colas: <span className="font-mono">{base}_upload / {base}_download</span></> : s.kind === 'queue' ? 'Se usa como comentario de cada cola.' : undefined} />
              <div className="grid grid-cols-2 gap-3">
                <NumberField label="Descarga" value={s.downMbps} onChange={(v) => set('downMbps', v)} suffix="Mbps" min={0} />
                <NumberField label="Subida" value={s.upMbps} onChange={(v) => set('upMbps', v)} suffix="Mbps" min={0} />
              </div>
              {s.kind !== 'pcq' && (
                <div className="space-y-3 rounded-lg border border-border/50 p-3">
                  <Toggle label="Con ráfaga (burst)" checked={s.burstOn} onChange={(v) => set('burstOn', v)} />
                  {s.burstOn && (
                    <div className="grid grid-cols-2 gap-3">
                      <NumberField label="Burst Rate ↓" value={s.burstLimitDown} onChange={(v) => set('burstLimitDown', v)} suffix="Mbps" min={0} />
                      <NumberField label="Burst Rate ↑" value={s.burstLimitUp} onChange={(v) => set('burstLimitUp', v)} suffix="Mbps" min={0} />
                      <NumberField label="Threshold ↓" value={s.burstThresholdDown} onChange={(v) => set('burstThresholdDown', v)} suffix="Mbps" min={0} />
                      <NumberField label="Threshold ↑" value={s.burstThresholdUp} onChange={(v) => set('burstThresholdUp', v)} suffix="Mbps" min={0} />
                      <NumberField label="Burst Time" value={s.burstTime} onChange={(v) => set('burstTime', v)} suffix="s" min={1} />
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {s.kind === 'queue' && (
            <>
              <Area label="Clientes" value={s.targets} onChange={(v) => set('targets', v)} placeholder={'10.10.0.10 Juan Perez\n10.10.0.11'} hint="Una línea por cliente: IP y, opcional, el nombre de la cola." />
              <div className="grid grid-cols-2 gap-3">
                <Text label="Prefijo si no hay nombre" value={s.namePrefix} onChange={(v) => set('namePrefix', v)} />
                <Text label="Cola padre (opcional)" value={s.parent} onChange={(v) => set('parent', v)} placeholder="isp_padre" />
              </div>
            </>
          )}

          {s.kind === 'pppoe' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Text label="Local address" value={s.localAddress} onChange={(v) => set('localAddress', v)} placeholder="10.20.0.1" />
                <Text label="Pool remoto" value={s.poolName} onChange={(v) => set('poolName', v)} placeholder="pool-pppoe" />
              </div>
              <Text label="Rangos del pool" value={s.poolRanges} onChange={(v) => set('poolRanges', v)} placeholder="10.20.0.2-10.20.3.254" hint="Vacío para no crear el pool (si ya existe)." />
              <Text label="DNS" value={s.dns} onChange={(v) => set('dns', v)} placeholder="8.8.8.8,1.1.1.1" />
              <Toggle label="Una sola sesión por usuario (only-one)" checked={s.onlyOne} onChange={(v) => set('onlyOne', v)} />
              <Area label="Usuarios (opcional)" value={secrets} onChange={setSecrets} placeholder={'juanperez clave123\nmarialopez clave456 10.20.5.10'} hint="Una línea por usuario: usuario, contraseña y, opcional, IP fija. No se guarda en ningún lado: se pierde al salir de la página." />
            </>
          )}

          {s.kind === 'pcq' && (
            <>
              <Area label="IPs o redes del plan (opcional)" value={s.pcqAddresses} onChange={(v) => set('pcqAddresses', v)} placeholder={'10.10.0.0/24\n10.10.1.15'} hint={<>Se cargan en la address-list <span className="font-mono">{base}</span>.</>} />
              <div className="grid grid-cols-2 gap-3">
                <NumberField label="Tope total ↓" value={s.totalDownMbps} onChange={(v) => set('totalDownMbps', v)} suffix="Mbps" min={0} hint="0 = sin tope" />
                <NumberField label="Tope total ↑" value={s.totalUpMbps} onChange={(v) => set('totalUpMbps', v)} suffix="Mbps" min={0} hint="0 = sin tope" />
              </div>
            </>
          )}

          {s.kind === 'suspension' && (
            <>
              <Text label="Lista de suspendidos" value={s.suspendList} onChange={(v) => set('suspendList', v)} hint="El sistema usa «suspendidos» si el router no tiene otra configurada." />
              <Area label="Clientes a suspender (opcional)" value={s.suspendAddresses} onChange={(v) => set('suspendAddresses', v)} placeholder={'10.10.0.10 Juan Perez\n10.10.0.11'} hint="Una línea por cliente: IP y, opcional, un comentario." />
              <Toggle label="Permitir DNS (necesario para la página de aviso)" checked={s.allowDns} onChange={(v) => set('allowDns', v)} />
              <Text label="Página de aviso (opcional)" value={s.noticeUrl} onChange={(v) => set('noticeUrl', v)} placeholder="10.0.0.5:8080" hint="IP[:puerto] de un servidor web: las visitas HTTP de los suspendidos se redirigen ahí." />
            </>
          )}
        </div>

        <div className="space-y-3 min-w-0">
          {warnings.map((w) => (
            <p key={w} className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">{w}</p>
          ))}
          <CodeBlock code={script} filename={`${s.kind === 'suspension' ? 'suspension' : `${s.kind}_${base}`}.rsc`} />
          <p className="text-[11px] text-muted-foreground">
            Pégalo en una terminal del router (Winbox → New Terminal) o súbelo como archivo y ejecútalo con <span className="font-mono">/import nombre.rsc</span>.
            Si el router lo gestiona el sistema, los cambios hechos a mano pueden sobrescribirse en la próxima sincronización.
          </p>
        </div>
      </div>
    </div>
  )
}
