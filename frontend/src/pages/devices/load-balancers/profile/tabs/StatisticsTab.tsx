import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertCircle, BarChart3, Loader2 } from 'lucide-react'
import api from '@/services/api'
import TrafficChart, { formatSpeed, type TrafficDataPoint } from '@/components/charts/TrafficChart'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { LbInterface } from '../types'
import { ConsumptionCard } from '../statistics/ConsumptionCard'
import { InterfaceStatsCard } from '../statistics/InterfaceStatsCard'
import { OutagesCard } from '../statistics/OutagesCard'
import { WanShareCard } from '../statistics/WanShareCard'
import {
  formatDuration, periodSeries, ROLE_LABEL, summedInterfaces, sumLiveRates, visibleInterfaces,
  type InterfaceFilter, type InterfaceStats, type LoadBalancerStats, type PeriodChoice,
} from '../statistics/statsData'

const PERIODS: Array<{ id: PeriodChoice; label: string }> = [
  { id: 'live', label: 'En vivo' },
  { id: '1h', label: '1 h' },
  { id: '24h', label: '1 día' },
  { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' },
  { id: 'month', label: 'Este mes' },
  { id: 'custom', label: 'Personalizado' },
]

const LIVE_POINTS = 120 // 10 minutos a una muestra cada 5 s

interface StatisticsTabProps {
  loadBalancerId: string | undefined
  interfaces: LbInterface[]
  /** Momento de la última lectura de `interfaces` (ms). */
  interfacesUpdatedAt: number
  pollingPaused: boolean
}

/** Estadísticas de las interfaces configuradas (WAN, LAN y bridge). */
export function StatisticsTab({ loadBalancerId: id, interfaces, interfacesUpdatedAt, pollingPaused }: StatisticsTabProps) {
  const hour12 = useTimeFormat() === '12H'
  const [period, setPeriod] = useState<PeriodChoice>('24h')
  const [filter, setFilter] = useState<InterfaceFilter>('all')
  const [draft, setDraft] = useState({ start: '', end: '' })
  const [custom, setCustom] = useState<{ start: string; end: string } | null>(null)

  // Historial en vivo: se acumula con cada lectura mientras la pestaña está abierta.
  const [history, setHistory] = useState<{ at: number; samples: Array<{ at: number; interfaces: LbInterface[] }> }>(
    { at: 0, samples: [] },
  )
  if (interfacesUpdatedAt !== history.at) {
    setHistory({
      at: interfacesUpdatedAt,
      samples: interfaces.length
        ? [...history.samples, { at: interfacesUpdatedAt, interfaces }].slice(-LIVE_POINTS)
        : history.samples,
    })
  }

  // En vivo, las tarjetas muestran además los datos de la última hora.
  const range = period === 'live' ? '1h' : period
  const { data: stats, isLoading, isError, error, isPlaceholderData } = useQuery<LoadBalancerStats>({
    queryKey: ['load-balancer-stats', id, range, range === 'custom' ? custom : null],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}/stats`, {
        params: { range, ...(range === 'custom' ? custom : {}) },
      })
      return data
    },
    enabled: range !== 'custom' || custom !== null,
    placeholderData: keepPreviousData,
    refetchInterval: !pollingPaused && (range === '1h' || range === '24h') ? 60_000 : false,
  })

  const formatMoment = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12 }) : '—'

  const all = stats?.interfaces ?? []
  // Si la interfaz elegida deja de estar configurada se vuelve a "Todas".
  const activeFilter = ['all', 'wan', 'lan'].includes(filter) || all.some((i) => i.name === filter) ? filter : 'all'
  const visible = visibleInterfaces(all, activeFilter)
  const summed = summedInterfaces(all, activeFilter)

  const liveSeries = (items: InterfaceStats[]): TrafficDataPoint[] =>
    history.samples.map((sample) => {
      const rates = sumLiveRates(items, sample.interfaces)
      return { timestamp: sample.at, rx_rate: rates?.download ?? null, tx_rate: rates?.upload ?? null }
    })
  const seriesFor = (items: InterfaceStats[]) =>
    period === 'live' ? liveSeries(items) : stats ? periodSeries(stats, items) : []

  const chart = seriesFor(summed)
  const spanHours = stats ? (new Date(stats.end).getTime() - new Date(stats.start).getTime()) / 3_600_000 : 0
  const chartRange = period === 'live' ? 'live' : spanHours <= 48 ? '24h' : '30d'

  const current = sumLiveRates(summed, interfaces)
  const total = (key: 'download_bytes' | 'upload_bytes') => summed.reduce((acc, i) => acc + i[key], 0)
  const peak = summed.reduce<InterfaceStats | null>(
    (best, i) => ((i.download_peak_bps ?? -1) > (best?.download_peak_bps ?? -1) ? i : best), null,
  )
  const measured = summed.filter((i) => i.availability_pct !== null)
  const availability = measured.length
    ? measured.reduce((acc, i) => acc + (i.availability_pct ?? 0), 0) / measured.length
    : null
  const periodLabel = period === 'live' ? 'última hora' : 'del periodo'

  const summedNote = summed.length > 1
    ? `Suma de ${summed.map((i) => i.label || i.name).join(', ')}`
    : summed[0] ? summed[0].label || summed[0].name : ''

  return (
    <div className="space-y-5">
      {/* Filtros: una sola fila sobre todo lo que afectan */}
      <div className="glass-card p-4 flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Periodo">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={period === p.id}
              onClick={() => setPeriod(p.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${period === p.id
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-muted-foreground hover:text-foreground hover:bg-secondary/60'}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <select
          aria-label="Interfaces"
          value={activeFilter}
          onChange={(e) => setFilter(e.target.value)}
          className="input-field w-auto text-xs py-1.5 ml-auto"
        >
          <option value="all">Todas las interfaces</option>
          <option value="wan">Solo WAN</option>
          <option value="lan">Solo LAN</option>
          {all.map((i) => (
            <option key={i.name} value={i.name}>{ROLE_LABEL[i.role]} · {i.label ? `${i.label} (${i.name})` : i.name}</option>
          ))}
        </select>
        {period === 'custom' && (
          <form
            className="w-full flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              setCustom({ start: new Date(draft.start).toISOString(), end: new Date(draft.end).toISOString() })
            }}
          >
            {(['start', 'end'] as const).map((key) => (
              <label key={key} className="text-xs text-muted-foreground space-y-1">
                <span className="block">{key === 'start' ? 'Desde' : 'Hasta'}</span>
                <input
                  type="datetime-local"
                  required
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  className="input-field text-xs py-1.5"
                />
              </label>
            ))}
            <button type="submit" className="btn-secondary text-xs py-1.5 px-3">Consultar</button>
          </form>
        )}
      </div>

      {isError ? (
        <Message icon={<AlertCircle className="w-8 h-8 text-destructive" />}>
          {(error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail?.toString()
            || 'No se pudieron cargar las estadísticas.'}
        </Message>
      ) : period === 'custom' && !custom ? (
        <Message icon={<BarChart3 className="w-8 h-8 opacity-40" />}>Elige las fechas y pulsa Consultar.</Message>
      ) : isLoading || !stats ? (
        <Message icon={<Loader2 className="w-8 h-8 animate-spin" />}>Cargando estadísticas...</Message>
      ) : all.length === 0 ? (
        <Message icon={<BarChart3 className="w-8 h-8 opacity-40" />}>
          No hay interfaces configuradas. Se configuran con el botón Balancear.
        </Message>
      ) : (
        <div className={`space-y-5 transition-opacity ${isPlaceholderData ? 'opacity-50' : ''}`}>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Tile label="Tráfico actual" value={current ? `↓ ${formatSpeed(current.download)}` : '—'} detail={current ? `↑ ${formatSpeed(current.upload)}` : 'Sin lectura'} />
            <Tile label={`Consumo ${periodLabel}`} value={formatBytes(total('download_bytes') + total('upload_bytes'))} detail={`↓ ${formatBytes(total('download_bytes'))} · ↑ ${formatBytes(total('upload_bytes'))}`} />
            <Tile
              label="Pico de descarga"
              value={peak?.download_peak_bps != null ? formatSpeed(peak.download_peak_bps) : '—'}
              detail={peak?.download_peak_at ? `${peak.label || peak.name} · ${formatMoment(peak.download_peak_at)}` : 'Sin datos'}
            />
            <Tile label="Disponibilidad" value={availability === null ? '—' : `${availability.toFixed(2)}%`} detail={measured.length > 1 ? 'Promedio de las interfaces' : 'Tiempo activo con datos'} />
            <Tile
              label="Caídas"
              value={String(summed.reduce((acc, i) => acc + i.outages, 0))}
              detail={`Tiempo caído: ${formatDuration(summed.reduce((acc, i) => acc + i.down_seconds, 0))}`}
            />
          </div>

          <section className="glass-card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Tráfico</h3>
                <p className="text-[11px] text-muted-foreground">{summedNote}</p>
              </div>
              <div className="flex gap-3 text-[11px] text-muted-foreground">
                <span><span className="inline-block w-2 h-2 rounded-full bg-cyan-400 mr-1" />Descarga</span>
                <span><span className="inline-block w-2 h-2 rounded-full bg-violet-400 mr-1" />Subida</span>
              </div>
            </div>
            {chart.some((d) => d.rx_rate !== null) ? (
              <TrafficChart data={chart} range={chartRange} height={280} animate={false} />
            ) : (
              <p className="py-16 text-center text-xs text-muted-foreground">
                {period === 'live' ? 'Esperando lecturas del equipo...' : 'Sin datos en este periodo.'}
              </p>
            )}
          </section>

          {(activeFilter === 'all' || activeFilter === 'wan') && stats.wan_share.length > 0 && (
            <WanShareCard shares={stats.wan_share} periodLabel={periodLabel} />
          )}

          <ConsumptionCard
            consumption={stats.consumption}
            items={summed}
            allNames={all.map((i) => i.name)}
            periodLabel={periodLabel}
            hour12={hour12}
          />

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visible.map((item) => (
              <InterfaceStatsCard
                key={item.name}
                item={item}
                live={interfaces.find((i) => i.name === item.name)}
                series={seriesFor([item])}
                formatMoment={formatMoment}
              />
            ))}
          </div>

          <OutagesCard
            outages={stats.outages.filter((o) => visible.some((i) => i.name === o.interface))}
            items={all}
            periodLabel={periodLabel}
            formatMoment={formatMoment}
          />
        </div>
      )}
    </div>
  )
}

function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="glass-card p-4">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold text-foreground mt-1">{value}</p>
      <p className="text-[11px] text-muted-foreground mt-0.5">{detail}</p>
    </div>
  )
}

function Message({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="glass-card p-10 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
      {icon}
      <p>{children}</p>
    </div>
  )
}
