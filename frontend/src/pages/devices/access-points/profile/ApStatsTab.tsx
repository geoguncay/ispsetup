/**
 * ApStatsTab — Gráficas históricas SNMP (señal/ruido, CCQ/estaciones, tráfico) y registro de caídas.
 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  Loader2,
  Radio,
  Users,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useTimeFormat } from '@/hooks/useDateFormat'
import {
  formatBps,
  getAccessPointStats,
  type ApStatsRange,
} from '@/services/accessPoints'
import { dbm, formatUptime, pct, signalTone, TONE_TEXT } from '@/pages/clients/snmpFormat'

interface Props {
  apId: string
  pollingPaused: boolean
}

const RANGES: Array<{ value: ApStatsRange; label: string }> = [
  { value: '24h', label: 'Últimas 24 h' },
  { value: '7d', label: '7 días' },
  { value: '30d', label: '30 días' },
]

export function ApStatsTab({ apId, pollingPaused }: Props) {
  const [range, setRange] = useState<ApStatsRange>('24h')
  const hour12 = useTimeFormat() === '12H'

  const { data, isLoading, isError } = useQuery({
    queryKey: ['ap-stats', apId, range],
    queryFn: () => getAccessPointStats(apId, range),
    refetchInterval: pollingPaused ? false : 60_000,
  })

  const fmtTick = (ts: string) =>
    new Date(ts).toLocaleString(
      'es',
      range === '24h'
        ? { hour: '2-digit', minute: '2-digit', hour12 }
        : { day: '2-digit', month: '2-digit', hour: '2-digit', hour12 },
    )

  const fmtFull = (ts: string) =>
    new Date(ts).toLocaleString('es', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12,
    })

  const chartData = useMemo(() => {
    if (!data?.samples) return []
    return data.samples.map((s) => ({
      ...s,
      tx_mbps: s.tx_bps != null ? Number((s.tx_bps / 1_000_000).toFixed(2)) : null,
      rx_mbps: s.rx_bps != null ? Number((s.rx_bps / 1_000_000).toFixed(2)) : null,
    }))
  }, [data])

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground gap-2 text-sm">
        <Loader2 className="w-5 h-5 animate-spin" /> Cargando estadísticas...
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="glass-card p-8 text-center text-sm text-destructive">
        No se pudieron cargar las estadísticas del AP.
      </div>
    )
  }

  const { summary, outages } = data
  const hasSignal = chartData.some((p) => p.signal_dbm != null || p.noise_dbm != null)
  const hasCcqOrSta = chartData.some((p) => p.ccq != null || p.connected_stations != null)
  const hasTraffic = chartData.some((p) => p.tx_mbps != null || p.rx_mbps != null)

  return (
    <div className="space-y-6">
      {/* Selector de rango */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
          <BarChart2 className="w-4 h-4 text-brand-400" />
          Rendimiento y disponibilidad
        </h3>
        <div className="flex gap-1 bg-secondary/40 p-1 rounded-lg border border-border/50">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setRange(r.value)}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                range === r.value
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPIs resumen */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="glass-card p-4">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wider font-semibold">Disponibilidad</p>
          <p className={`text-xl font-bold font-mono mt-1 ${
            summary.availability_pct == null
              ? 'text-muted-foreground'
              : summary.availability_pct >= 99
                ? 'text-emerald-400'
                : summary.availability_pct >= 95
                  ? 'text-amber-400'
                  : 'text-rose-400'
          }`}>
            {summary.availability_pct != null ? `${summary.availability_pct}%` : '—'}
          </p>
        </div>
        <div className="glass-card p-4">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wider font-semibold">Señal prom. / mín.</p>
          <p className={`text-xl font-bold font-mono mt-1 ${TONE_TEXT[signalTone(summary.avg_signal_dbm)]}`}>
            {dbm(summary.avg_signal_dbm)}
          </p>
          {summary.min_signal_dbm != null && (
            <p className="text-[11px] text-muted-foreground font-mono">Mín: {dbm(summary.min_signal_dbm)}</p>
          )}
        </div>
        <div className="glass-card p-4">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wider font-semibold">CCQ promedio</p>
          <p className="text-xl font-bold font-mono text-foreground mt-1">{pct(summary.avg_ccq)}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wider font-semibold">Máx. estaciones</p>
          <p className="text-xl font-bold font-mono text-cyan-400 mt-1">
            {summary.max_stations != null ? summary.max_stations : '—'}
          </p>
        </div>
        <div className="glass-card p-4">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wider font-semibold">Cortes / Caído</p>
          <p className={`text-xl font-bold font-mono mt-1 ${summary.outages_count > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
            {summary.outages_count}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {summary.total_downtime_seconds > 0 ? formatUptime(summary.total_downtime_seconds) : 'Sin caídas'}
          </p>
        </div>
      </div>

      {/* Gráfica 1: Señal y Ruido */}
      <div className="glass-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Radio className="w-4 h-4 text-cyan-400" />
            Señal y piso de ruido (dBm)
          </h4>
          <span className="text-[11px] text-muted-foreground">{chartData.length} muestras</span>
        </div>
        {chartData.length < 2 || !hasSignal ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            Aún no hay suficientes muestras de señal en este período.
          </p>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis dataKey="timestamp" tickFormatter={fmtTick} minTickGap={40}
                       tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                <YAxis domain={['auto', 'auto']} unit=" dBm" width={64}
                       tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                <Tooltip
                  contentStyle={{ background: 'rgba(15,15,25,0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, fontSize: 12 }}
                  labelFormatter={(ts) => fmtFull(ts as string)}
                  formatter={(v, name) => [`${v} dBm`, name === 'signal_dbm' ? 'Señal' : 'Ruido']}
                />
                <Line type="monotone" dataKey="signal_dbm" stroke="#22d3ee" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line type="monotone" dataKey="noise_dbm" stroke="#a78bfa" strokeWidth={1.5} strokeDasharray="4 3" dot={false} connectNulls={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Gráfica 2 y 3 en grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="glass-card p-5 space-y-3">
          <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400" />
            CCQ (%) y estaciones conectadas
          </h4>
          {chartData.length < 2 || !hasCcqOrSta ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              Sin muestras suficientes de CCQ o estaciones.
            </p>
          ) : (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="timestamp" tickFormatter={fmtTick} minTickGap={40}
                         tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                  <YAxis yAxisId="ccq" domain={[0, 100]} unit="%" width={48}
                         tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                  <YAxis yAxisId="sta" orientation="right" allowDecimals={false} width={36}
                         tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                  <Tooltip
                    contentStyle={{ background: 'rgba(15,15,25,0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, fontSize: 12 }}
                    labelFormatter={(ts) => fmtFull(ts as string)}
                    formatter={(v, name) =>
                      name === 'ccq' ? [`${v}%`, 'CCQ'] : [String(v), 'Estaciones']
                    }
                  />
                  <Line yAxisId="ccq" type="monotone" dataKey="ccq" stroke="#10b981" strokeWidth={2} dot={false} isAnimationActive={false} />
                  <Line yAxisId="sta" type="monotone" dataKey="connected_stations" stroke="#f59e0b" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="glass-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Activity className="w-4 h-4 text-brand-400" />
              Tráfico de interfaz (Mbps)
            </h4>
            {(summary.avg_tx_bps != null || summary.avg_rx_bps != null) && (
              <span className="text-[11px] font-mono text-muted-foreground">
                Prom: ↑ {formatBps(summary.avg_tx_bps)} · ↓ {formatBps(summary.avg_rx_bps)}
              </span>
            )}
          </div>
          {chartData.length < 2 || !hasTraffic ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              Sin muestras suficientes de tráfico de interfaz (se calcula a partir de dos lecturas SNMP consecutivas).
            </p>
          ) : (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="timestamp" tickFormatter={fmtTick} minTickGap={40}
                         tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                  <YAxis unit=" M" width={54}
                         tick={{ fontSize: 10, fill: 'rgba(255,255,255,0.45)' }} stroke="rgba(255,255,255,0.1)" />
                  <Tooltip
                    contentStyle={{ background: 'rgba(15,15,25,0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, fontSize: 12 }}
                    labelFormatter={(ts) => fmtFull(ts as string)}
                    formatter={(v, name) => [`${v} Mbps`, name === 'tx_mbps' ? 'TX (salida)' : 'RX (entrada)']}
                  />
                  <Area type="monotone" dataKey="tx_mbps" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />
                  <Area type="monotone" dataKey="rx_mbps" stroke="#a855f7" fill="#a855f7" fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Historial de caídas */}
      <div className="glass-card p-5 space-y-3">
        <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400" />
          Historial de caídas ({outages.length})
        </h4>
        {outages.length === 0 ? (
          <p className="flex items-center gap-2 py-4 text-xs text-emerald-400">
            <CheckCircle2 className="w-4 h-4" />
            Sin caídas registradas en este período.
          </p>
        ) : (
          <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Inicio</th>
                  <th>Recuperación</th>
                  <th>Duración</th>
                  <th>Motivo</th>
                </tr>
              </thead>
              <tbody>
                {outages.map((o) => (
                  <tr key={o.id}>
                    <td className="font-mono text-xs">{fmtFull(o.started_at)}</td>
                    <td className="font-mono text-xs">
                      {o.ended_at ? fmtFull(o.ended_at) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded bg-rose-500/15 text-rose-400 text-[11px] font-semibold">
                          En curso
                        </span>
                      )}
                    </td>
                    <td className="text-xs text-muted-foreground">
                      {o.duration_seconds != null ? formatUptime(o.duration_seconds) : '—'}
                    </td>
                    <td className="text-xs text-muted-foreground">{o.reason || 'Sin respuesta'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
