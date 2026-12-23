import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

/**
 * Snapshot de interfaces del balanceador en vivo, por el WebSocket que publica la tarea
 * `poll_lb_interfaces`. Cada mensaje actualiza la caché de `['load-balancer-interfaces', id]`,
 * así que la pantalla no necesita pedir nada por HTTP mientras el canal esté abierto.
 * Devuelve si el canal está conectado: si no lo está, quien llama debe seguir sondeando.
 */
export function useLbLiveInterfaces(id: string | undefined, paused: boolean): boolean {
  const queryClient = useQueryClient()
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    if (!id || paused) return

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
      return `${wsProtocol}//${wsHost}/api/load-balancers/ws/${id}?token=${token}`
    })()

    const ws = new WebSocket(wsUrl)
    ws.onopen = () => setConnected(true)
    ws.onclose = () => setConnected(false)
    ws.onerror = () => setConnected(false)
    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data)
        if (Array.isArray(payload.interfaces)) {
          queryClient.setQueryData(['load-balancer-interfaces', id], payload.interfaces)
        }
      } catch (err) {
        console.error('Error al procesar mensaje de interfaces en vivo:', err)
      }
    }

    return () => {
      ws.close()
    }
  }, [id, paused, queryClient])

  // Sin id o pausado no hay canal: se deriva en vez de resetear el estado dentro del efecto.
  return connected && !!id && !paused
}
