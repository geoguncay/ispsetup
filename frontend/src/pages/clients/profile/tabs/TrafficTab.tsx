import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { formatSpeed } from '@/components/charts/TrafficChart'
import TrafficVolumeChart from '@/components/charts/TrafficVolumeChart'
import { formatVolume } from '@/lib/traffic'
import { TrafficInsights } from './TrafficInsights'

type TrafficRange = '1h' | '24h' | '7d' | '30d'

const PERIOD_OPTIONS: Array<{ id: TrafficRange; label: string }> = [
  { id: '1h', label: '1 hora' },
  { id: '24h', label: '24 horas' },
  { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' },
]

interface TrafficTabProps {
  clientId: string | undefined
  routerId: string | null | undefined
  /** Velocidad del plan activo, para comparar el uso (Mbps). */
  planDownMbps?: number | null
  planUpMbps?: number | null
}

/** Tráfico del cliente: histórico por periodo (1 h, 24 h, 7 d, 30 d) en ventana móvil y tasa actual en vivo. */
export function TrafficTab({ clientId: id, routerId, planDownMbps = null, planUpMbps = null }: TrafficTabProps) {
  const [trafficRange, setTrafficRange] = useState<TrafficRange>('24h')
  const [liveRate, setLiveRate] = useState<{ rx: number; tx: number } | null>(null)

  const { data: historicalTraffic = null, isLoading: isLoadingHistorical } = useQuery({
    queryKey: ['client-traffic-historical', id, trafficRange],
    queryFn: async () => {
      const { data } = await api.get(`/traffic/client/${id}`, {
        params: { range: trafficRange, period_mode: 'rolling' },
      })
      return data
    },
    enabled: Boolean(id),
    refetchInterval: 30_000,
  })

  useEffect(() => {
    if (!routerId || !id) return

    const wsUrl = (() => {
      const token = localStorage.getItem('access_token') || ''
      const apiHost = import.meta.env.VITE_API_URL
      let wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      let wsHost = window.location.host
      if (apiHost) {
        try {
          const url = new URL(apiHost)
          wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
          wsHost = url.host
        } catch {
          // URL inválida: se mantiene el host actual
        }
      }
      return `${wsProtocol}//${wsHost}/api/traffic/ws/${routerId}?token=${token}`
    })()

    const ws = new WebSocket(wsUrl)

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data)
        const clients = payload.clients || []
        const mySample = clients.find((c: any) => c.client_id === id)
        setLiveRate({
          rx: mySample ? mySample.rx_rate || 0 : 0,
          tx: mySample ? mySample.tx_rate || 0 : 0,
        })
      } catch (err) {
        console.error('Error en WebSocket de tráfico de cliente:', err)
      }
    }

    return () => {
      ws.close()
    }
  }, [id, routerId])

  return (
    <div className="space-y-6 font-sans animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Volumen consumido</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Datos descargados y subidos en el periodo seleccionado, contado hacia atrás desde ahora.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Periodo">
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={trafficRange === option.id}
              onClick={() => setTrafficRange(option.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${trafficRange === option.id
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {isLoadingHistorical ? (
        <div className="bg-secondary/10 p-5 rounded-xl border border-border/40 h-[340px] flex flex-col items-center justify-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin text-primary" />
          <p className="text-xs font-medium">Cargando datos históricos...</p>
        </div>
      ) : !historicalTraffic?.samples?.length ? (
        <div className="space-y-4">
          {liveRate && (
            <div className="rounded-xl border border-border/40 bg-secondary/10 p-4 max-w-xs">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Tráfico ahora</p>
              <p className="mt-1 font-mono text-sm font-bold text-foreground">
                ↓ {formatSpeed(liveRate.rx)} · ↑ {formatSpeed(liveRate.tx)}
              </p>
            </div>
          )}
          <div className="bg-secondary/10 p-5 rounded-xl border border-border/40 h-[340px] flex flex-col items-center justify-center text-muted-foreground text-center">
            <p className="text-sm font-medium">No se encontraron estadísticas de tráfico para el periodo seleccionado.</p>
            <p className="text-xs text-muted-foreground mt-1">El colector podría no tener suficientes datos almacenados.</p>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border/40 bg-secondary/10 p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Tráfico ahora</p>
              <p className="mt-1 font-mono text-sm font-bold text-foreground leading-tight">
                {liveRate ? (
                  <>↓ {formatSpeed(liveRate.rx)}<br />↑ {formatSpeed(liveRate.tx)}</>
                ) : (
                  '—'
                )}
              </p>
            </div>
            <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Descargado</p>
              <p className="mt-1 font-mono text-lg font-bold text-cyan-400">
                {formatVolume(historicalTraffic.totals.download_bytes)}
              </p>
            </div>
            <div className="rounded-xl border border-violet-500/20 bg-violet-500/5 p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Subido</p>
              <p className="mt-1 font-mono text-lg font-bold text-violet-400">
                {formatVolume(historicalTraffic.totals.upload_bytes)}
              </p>
            </div>
            <div className="rounded-xl border border-border/40 bg-secondary/10 p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Consumo total</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                {formatVolume(historicalTraffic.totals.total_bytes)}
              </p>
            </div>
          </div>
          <TrafficInsights
            samples={historicalTraffic.samples}
            periodStart={historicalTraffic.start}
            periodEnd={historicalTraffic.end}
            planDownMbps={planDownMbps}
            planUpMbps={planUpMbps}
          />
          <div className="bg-secondary/10 p-5 rounded-xl border border-border/40 min-h-[300px]">
            <TrafficVolumeChart
              data={historicalTraffic.samples}
              periodStart={historicalTraffic.start}
              periodEnd={historicalTraffic.end}
              height={300}
            />
          </div>
        </>
      )}
    </div>
  )
}
