import { useEffect, useState } from 'react'
import type { TrafficDataPoint } from '@/components/charts/TrafficChart'
import type { InterfaceRates } from './topologyTypes'

/** Muestras de tasa que se guardan por interfaz para las minigráficas (una cada pocos segundos). */
const HISTORY_POINTS = 60

/**
 * Ranking en vivo de clientes por consumo y bytes del bridge, vía WebSocket
 * del canal de tráfico del router. Solo se conecta si el router ya tiene
 * sus ajustes operativos configurados.
 */
export function useRouterLiveTraffic(
  routerId: string | undefined,
  settingsConfigured: boolean | undefined,
  trafficAccounting: string | undefined,
) {
  const [liveClients, setLiveClients] = useState<any[]>([])
  const [interfaceRates, setInterfaceRates] = useState<InterfaceRates>({})
  const [interfaceHistory, setInterfaceHistory] = useState<Record<string, TrafficDataPoint[]>>({})
  const [bridgeBytes, setBridgeBytes] = useState<{ rx: number; tx: number } | null>(null)

  useEffect(() => {
    if (settingsConfigured !== true) return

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
        } catch { }
      }
      return `${wsProtocol}//${wsHost}/api/traffic/ws/${routerId}?token=${token}`
    })()

    const ws = new WebSocket(wsUrl)

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data)
        const clients = payload.clients || []
        const interfaces = payload.interfaces || []

        // En modo Traffic Flow, el colector NetFlow (clientes) y el polling
        // de interfaces (poll_traffic) publican mensajes separados en el
        // mismo canal Redis. Un mensaje con interfaces no vacías viene del
        // polling y no trae datos reales de clientes en esta modalidad; se
        // ignora para no pisar el último dato de clientes que sí reportó NetFlow.
        const isTrafficFlow = trafficAccounting === 'traffic_flow'
        if (!(isTrafficFlow && interfaces.length > 0)) {
          const sortedClients = [...clients].sort((a: any, b: any) => (b.rx_rate + b.tx_rate) - (a.rx_rate + a.tx_rate))
          setLiveClients(sortedClients)
        }
        if (interfaces.length > 0) {
          setInterfaceRates(Object.fromEntries(
            interfaces.map((i: any) => [i.name, { rx_rate: i.rx_rate || 0, tx_rate: i.tx_rate || 0 }]),
          ))
        }
        if (interfaces.length > 0) {
          const at = Date.now()
          setInterfaceHistory((previous) => {
            const next = { ...previous }
            for (const i of interfaces) {
              next[i.name] = [...(previous[i.name] ?? []), { timestamp: at, rx_rate: i.rx_rate || 0, tx_rate: i.tx_rate || 0 }]
                .slice(-HISTORY_POINTS)
            }
            return next
          })
        }
        const bridge = interfaces.find((i: any) => i.name === 'bridge1')
        if (bridge) setBridgeBytes({ rx: bridge.rx_bytes || 0, tx: bridge.tx_bytes || 0 })
      } catch (err) {
        console.error('Error al procesar mensaje de tráfico en vivo:', err)
      }
    }

    return () => {
      ws.close()
    }
  }, [routerId, settingsConfigured, trafficAccounting])

  return { liveClients, bridgeBytes, interfaceRates, interfaceHistory }
}
