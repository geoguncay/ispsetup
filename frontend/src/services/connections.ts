/**
 * Cliente del Mapa de Conexiones (/maps/connections-map): conexiones activas del firewall
 * de un router, agrupadas por país y ciudad remota.
 */
import api from '@/services/api'

export interface ConnectionsRouter {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
}

export interface ConnectionCountry {
  code: string
  name: string | null
  count: number
  ips: number
}

export interface ConnectionCity {
  latitude: number
  longitude: number
  city: string | null
  country_code: string
  count: number
  ips: number
}

export interface ConnectionRemote {
  ip: string
  protocol: string
  count: number
  orig_bytes: number
  repl_bytes: number
}

export interface ConnectionsMapData {
  router: ConnectionsRouter
  geoip_available: boolean
  geoip_error: string | null
  total_connections: number
  remote_connections: number
  unlocated_connections: number
  countries: ConnectionCountry[]
  cities: ConnectionCity[]
  protocols: Record<string, number>
  top_remotes: ConnectionRemote[]
}

export async function fetchConnectionsMap(routerId: string, top = 25): Promise<ConnectionsMapData> {
  // Un firewall con muchas conexiones tarda más que el timeout general (15 s) de la API
  const { data } = await api.get<ConnectionsMapData>('/maps/connections', {
    params: { router_id: routerId, top },
    timeout: 60_000,
  })
  return data
}
