import { Antenna } from 'lucide-react'
import { useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useBucketFormat } from './useBucketFormat'
import { signalTone, VENDOR_LABELS } from '../../snmpFormat'
import type { ClientStats, RadioDevice } from './types'
import { AXIS, fmtPct, GRID, SERIES, STATUS, TOOLTIP_STYLE } from './chartTheme'
import { Empty, Legend, Section, StatTile } from './chartKit'

const dbm = (v: number | null) => (v == null ? '—' : `${Math.round(v)} dBm`)

function DeviceBlock({ device, threshold, hourly, timezone }: { device: RadioDevice; threshold: number; hourly: boolean; timezone: string }) {
  const fmt = useBucketFormat(timezone, hourly)
  const tone = signalTone(device.signal_avg_dbm)
  const xAxis = useChartXAxisLayout()
  return (
    <div className="space-y-3 rounded-xl border border-border bg-background/30 p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Antenna className="h-4 w-4 text-brand-400" />
        <span className="font-mono">{device.ip}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {device.vendor ? VENDOR_LABELS[device.vendor] ?? device.vendor : ''} · {device.samples} lecturas
        </span>
      </p>
      {device.samples === 0 ? (
        <Empty>Sin lecturas SNMP en este periodo (el historial se guarda 35 días).</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatTile label="Señal media" value={dbm(device.signal_avg_dbm)} tone={tone === 'none' ? 'default' : tone} hint={`Peor ${dbm(device.signal_min_dbm)}`} />
            <StatTile label="SNR medio" value={device.snr_avg_db == null ? '—' : `${Math.round(device.snr_avg_db)} dB`} hint={`Ruido ${dbm(device.noise_avg_dbm)}`} />
            <StatTile label="CCQ medio" value={fmtPct(device.ccq_avg_pct, 0)} />
            <StatTile
              label="Tasas TX / RX"
              value={device.tx_rate_avg_mbps == null ? '—' : `${Math.round(device.tx_rate_avg_mbps)} / ${Math.round(device.rx_rate_avg_mbps ?? 0)}`}
              hint="Mbps, media del periodo"
            />
            <StatTile
              label="Señal débil"
              value={fmtPct(device.weak_signal_pct, 0)}
              tone={device.weak_signal_pct == null ? 'default' : device.weak_signal_pct === 0 ? 'good' : device.weak_signal_pct < 10 ? 'warn' : 'bad'}
              hint={`Del tiempo bajo ${threshold} dBm`}
            />
          </div>
          {device.series.length >= 2 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground">Señal y ruido por {hourly ? 'hora' : 'día'} (dBm)</p>
                <Legend items={[
                  { label: 'Señal', color: SERIES.primary },
                  { label: 'Ruido', color: SERIES.secondary },
                  { label: `Umbral ${threshold} dBm`, color: STATUS.warning, dashed: true },
                ]} />
              </div>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={device.series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
                    <XAxis dataKey="bucket" tickFormatter={fmt.tick} {...AXIS} {...xAxis} />
                    <YAxis domain={['auto', 'auto']} unit=" dBm" width={68} {...AXIS} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      labelFormatter={(v) => fmt.label(String(v))}
                      formatter={(v, name) => [dbm(v as number), name === 'signal_avg_dbm' ? 'Señal' : 'Ruido']}
                    />
                    <ReferenceLine y={threshold} stroke={STATUS.warning} strokeDasharray="4 3" strokeOpacity={0.7} />
                    <Line type="monotone" dataKey="signal_avg_dbm" stroke={SERIES.primary} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                    <Line type="monotone" dataKey="noise_avg_dbm" stroke={SERIES.secondary} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** Señal de las antenas del cliente leída por SNMP. */
export function RadioSection({ stats }: { stats: ClientStats }) {
  const { radio, period } = stats
  return (
    <Section title="Radio" subtitle="Lecturas SNMP de los equipos marcados con “Monitorear por SNMP”.">
      {radio.devices.length === 0 ? (
        <Empty>Este cliente no tiene equipos monitoreados por SNMP (se activa en “Editar cliente” → Equipos).</Empty>
      ) : (
        <div className="space-y-3">
          {radio.devices.map((d) => (
            <DeviceBlock key={d.ip} device={d} threshold={radio.weak_signal_threshold_dbm} hourly={period.resolution_seconds === 3600} timezone={stats.timezone} />
          ))}
        </div>
      )}
    </Section>
  )
}
