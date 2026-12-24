import { useState } from 'react'
import { formatAxisTime, useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { useQuery } from '@tanstack/react-query'
import { Antenna, Loader2, AlertTriangle } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import api from '@/services/api'
import { useTimeFormat } from '@/hooks/useDateFormat'
import type { SnmpReading } from '@/services/systemSettings'
import { timeAgo } from '../connectionStatus'
import { dbm, formatUptime, mbps, pct, signalTone, TONE_TEXT, VENDOR_LABELS } from '../snmpFormat'

type Range = '24h' | '7d'

interface SnmpSample {
  timestamp: string
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
}

interface SnmpDevice {
  inventory_assignment_id: string
  item_name: string | null
  ip: string | null
  status: (SnmpReading & { last_ok_at: string | null; checked_at: string }) | null
  samples: SnmpSample[]
}

interface EquipmentSnmpResponse {
  enabled: boolean
  interval_minutes: number
  range: Range
  devices: SnmpDevice[]
}

function Metric({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`font-mono text-sm font-bold ${className || 'text-foreground'}`}>{value}</p>
    </div>
  )
}

function SignalChart({ samples, range }: { samples: SnmpSample[]; range: Range }) {
  const hour12 = useTimeFormat() === '12H'
  const fmt = (ts: string) => {
    const date = new Date(ts)
    if (range === '24h') return formatAxisTime(date, hour12)
    return `${date.toLocaleDateString('es', { day: '2-digit', month: '2-digit' })} ${formatAxisTime(date, hour12)}`
  }
  const xAxis = useChartXAxisLayout()
  if (samples.length < 2) {
    return <p className="py-6 text-center text-xs text-muted-foreground">Aún no hay suficientes lecturas para la gráfica.</p>
  }
  return (
    <div className="h-48">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={samples} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
          <XAxis dataKey="timestamp" tickFormatter={fmt} stroke="rgba(255,255,255,0.1)" {...xAxis} />
          <YAxis domain={['auto', 'auto']} unit=" dBm" width={64}
                 tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
          <Tooltip
            contentStyle={{ background: 'rgba(15,15,25,0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, fontSize: 12 }}
            labelFormatter={(ts) => new Date(ts as string).toLocaleString('es', { hour12 })}
            formatter={(v, name) => [`${v} dBm`, name === 'signal_dbm' ? 'Señal' : 'Ruido']}
          />
          <Line type="monotone" dataKey="signal_dbm" stroke="#22d3ee" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
          <Line type="monotone" dataKey="noise_dbm" stroke="#a78bfa" strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function DeviceCard({ device, range, intervalMinutes }: { device: SnmpDevice; range: Range; intervalMinutes: number }) {
  const s = device.status
  return (
    <div className="glass-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Antenna className="w-4 h-4 text-brand-400" /> {device.item_name ?? 'Equipo'}
            <span className="font-mono text-xs font-normal text-muted-foreground">{device.ip ?? 'sin IP'}</span>
          </h4>
          {s?.sys_name && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {s.sys_name}{s.vendor ? ` · ${VENDOR_LABELS[s.vendor] ?? s.vendor}` : ''}{s.ssid ? ` · SSID ${s.ssid}` : ''}
              {s.frequency_mhz ? ` · ${s.frequency_mhz} MHz` : ''}
            </p>
          )}
        </div>
        {s && (
          <span
            className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${s.reachable
              ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
              : 'text-rose-400 bg-rose-500/10 border-rose-500/20'}`}
            title={`Última consulta ${timeAgo(s.checked_at)}`}
          >
            {s.reachable ? 'Responde por SNMP' : 'Sin respuesta SNMP'}
          </span>
        )}
      </div>

      {!device.ip ? (
        <p className="text-xs text-muted-foreground">El equipo no tiene IP: indícala en "Editar cliente" para poder sondearlo.</p>
      ) : !s ? (
        <p className="text-xs text-muted-foreground">Pendiente de la primera lectura (se consulta cada {intervalMinutes} min).</p>
      ) : (
        <>
          {!s.reachable && (
            <p className="flex items-start gap-2 text-xs text-amber-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {s.error ?? 'Sin respuesta'}.
                {s.last_ok_at ? ` Datos de la última lectura correcta (${timeAgo(s.last_ok_at)}).` : ' Revisa que SNMP esté activo en el equipo.'}
              </span>
            </p>
          )}
          {s.last_ok_at && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
                <Metric label="Señal" value={dbm(s.signal_dbm)} className={TONE_TEXT[signalTone(s.signal_dbm)]} />
                <Metric label="Ruido" value={dbm(s.noise_dbm)} />
                <Metric label="CCQ" value={pct(s.ccq)} />
                <Metric label="TX / RX" value={`${mbps(s.tx_rate_mbps)} / ${mbps(s.rx_rate_mbps)}`} />
                <Metric label="airMAX Q / C" value={s.quality != null ? `${pct(s.quality)} / ${pct(s.capacity)}` : '—'} />
                <Metric label="Uptime" value={formatUptime(s.uptime_seconds)} />
              </div>
              <SignalChart samples={device.samples} range={range} />
            </>
          )}
        </>
      )}
    </div>
  )
}

/** Lecturas SNMP de los equipos del cliente marcados con "Monitorear por SNMP". */
export function EquipmentSnmpPanel({ clientId }: { clientId: string }) {
  const [range, setRange] = useState<Range>('24h')
  const { data, isLoading } = useQuery<EquipmentSnmpResponse>({
    queryKey: ['client-equipment-snmp', clientId, range],
    queryFn: async () => (await api.get(`/clients/${clientId}/equipment-snmp`, { params: { range } })).data,
    refetchInterval: 60_000,
  })

  if (isLoading || !data) {
    return <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
  }
  if (data.devices.length === 0) {
    return (
      <p className="glass-card p-4 text-xs text-muted-foreground">
        Ningún equipo de este cliente está marcado con "Monitorear por SNMP" (se marca en "Editar cliente" → Equipos).
      </p>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider">Señal del equipo (SNMP)</h3>
        <div className="flex gap-1">
          {(['24h', '7d'] as Range[]).map((r) => (
            <button
              key={r} type="button" onClick={() => setRange(r)}
              className={`px-2 py-0.5 rounded text-[11px] font-semibold ${range === r ? 'bg-brand-500/20 text-brand-300' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>
      {!data.enabled && (
        <p className="flex items-center gap-2 text-xs text-amber-400">
          <AlertTriangle className="w-4 h-4" /> El monitoreo SNMP está apagado o sin community (Ajustes → Integraciones).
        </p>
      )}
      {data.devices.map((d) => <DeviceCard key={d.inventory_assignment_id} device={d} range={range} intervalMinutes={data.interval_minutes} />)}
    </div>
  )
}
