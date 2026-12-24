import type { RouterRead } from '@/types/api'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search, Download, Users, Settings2 } from 'lucide-react'
import api from '@/services/api'
import { formatSpeed } from '@/components/charts/TrafficChart'
import { formatQueueLimit } from '../format'
import type { Client } from '../types'

const CLIENTS_PER_PAGE = 10

interface ClientsTabProps {
  routerId: string | undefined
  router: RouterRead
  isAdmin: boolean
  onImportClick: () => void
  /** Abre el diálogo de ajustes de servicios del router. */
  onOpenServices: () => void
  /** Ranking en vivo del canal de tráfico (respaldo del tráfico actual cuando no hay cola). */
  liveClients: Array<{ client_id: string; rx_rate: number; tx_rate: number }>
  pollingPaused: boolean
}

interface RouterQueue {
  target: string
  max_limit: string | undefined
  rate_human: string | undefined
}

const queueIp = (target: string) => target.split('/')[0]

/** Clientes asociados al router, con búsqueda y paginación. */
export function ClientsTab({ routerId: id, router, isAdmin, onImportClick, onOpenServices, liveClients, pollingPaused }: ClientsTabProps) {
  const navigate = useNavigate()
  // Búsqueda y página en la URL: al volver desde el perfil de un cliente se conserva la vista.
  const [searchParams, setSearchParams] = useSearchParams()
  const searchTerm = searchParams.get('q') ?? ''
  const clientsPage = Math.max(1, Number(searchParams.get('page')) || 1)
  const updateView = (changes: { q?: string; page?: number }) => {
    const next = new URLSearchParams(searchParams)
    if (changes.q !== undefined) {
      if (changes.q) next.set('q', changes.q)
      else next.delete('q')
    }
    if (changes.page !== undefined) {
      if (changes.page > 1) next.set('page', String(changes.page))
      else next.delete('page')
    }
    setSearchParams(next, { replace: true })
  }
  const setSearchTerm = (q: string) => updateView({ q, page: 1 })
  const setClientsPage = (update: number | ((previous: number) => number)) =>
    updateView({ page: typeof update === 'function' ? update(clientsPage) : update })
  const clientsLimit = CLIENTS_PER_PAGE

  const { data: paginatedClientsData = { items: [], total: 0 } } = useQuery({
    queryKey: ['router-clients-paginated', id, clientsPage, searchTerm],
    queryFn: async () => {
      const params: any = {
        router_id: id,
        skip: (clientsPage - 1) * clientsLimit,
        limit: clientsLimit
      }
      if (searchTerm.trim()) {
        params.search = searchTerm
      }
      const { data } = await api.get(`/clients`, { params })
      return data
    },
    enabled: Boolean(id),
  })

  // Colas simples del router: límite aplicado y tráfico actual de cada cliente (se cruzan por IP).
  const usesSimpleQueues = !router?.settings_configured
    || router?.speed_control_type === 'simple_queues'
    || router?.speed_control_type === 'dhcp_lease_dynamic'
  const { data: queues = [] } = useQuery<RouterQueue[]>({
    queryKey: ['router-queues', id],
    queryFn: async () => (await api.get(`/routers/${id}/queues`)).data,
    enabled: Boolean(id) && router?.status === 'online' && usesSimpleQueues,
    refetchInterval: pollingPaused ? false : 10_000,
    retry: false,
  })
  const queueByIp = new Map(queues.map((queue) => [queueIp(queue.target), queue]))
  const liveByClient = new Map(liveClients.map((live) => [live.client_id, live]))

  const speedOf = (client: Client): string => {
    const queue = client.static_ip?.ip ? queueByIp.get(client.static_ip.ip) : undefined
    if (queue) return formatQueueLimit(queue.max_limit)
    const plan = client.plan_activo
    if (plan?.speed_up_mbps != null && plan.speed_down_mbps != null) {
      return `↑ ${plan.speed_up_mbps} Mbps / ↓ ${plan.speed_down_mbps} Mbps`
    }
    return '—'
  }

  const trafficOf = (client: Client): string => {
    const queue = client.static_ip?.ip ? queueByIp.get(client.static_ip.ip) : undefined
    if (queue?.rate_human) return queue.rate_human
    const live = liveByClient.get(client.id)
    // En el canal en vivo, tx es lo que sube el cliente y rx lo que descarga.
    return live ? `↑ ${formatSpeed(live.tx_rate)} / ↓ ${formatSpeed(live.rx_rate)}` : '—'
  }

  const totalPages = Math.ceil((paginatedClientsData.total || 0) / clientsLimit)

  return (
            <div className="space-y-4">
              {/* Barra de Búsqueda y Acciones */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-grow max-w-md">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Buscar cliente por name, cédula o IP..."
                    className="input-field pl-10"
                  />
                </div>
                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      onClick={onImportClick}
                      className="btn-secondary text-brand-400 hover:text-brand-300 text-xs py-2 px-3 flex items-center gap-1.5"
                      title={router.status === 'online' ? undefined : 'El router está fuera de línea: los clientes se guardan y su configuración queda pendiente de sincronizar.'}
                    >
                      <Download className="w-3.5 h-3.5" />
                      Importación rápida
                    </button>
                    <button
                      onClick={onOpenServices}
                      className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5"
                    >
                      <Settings2 className="w-3.5 h-3.5" />
                      Ajustes de servicios
                    </button>
                  </div>
                )}
              </div>

              {paginatedClientsData.items.length === 0 ? (
                <div className="glass-card p-8 text-center text-muted-foreground">
                  <Users className="w-10 h-10 mx-auto mb-2 text-muted-foreground/60" />
                  No se encontraron clientes asignados a este router que coincidan con la búsqueda.
                </div>
              ) : (
                <>
                  <div className="glass-card overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Cliente</th>
                          <th className="hidden sm:table-cell">Cédula</th>
                          <th>IP</th>
                          <th>Plan</th>
                          <th>Upload / Download</th>
                          <th className="hidden md:table-cell">Tráfico actual</th>
                          <th>Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedClientsData.items.map((client: Client) => (
                          <tr
                            key={client.id}
                            onClick={() => navigate(`/clients/${client.id}`)}
                            className="hover:bg-secondary/40 cursor-pointer transition-colors"
                          >
                            <td>
                              <div className="font-semibold text-sm text-foreground">{client.full_name}</div>
                              <div className="text-xs text-muted-foreground capitalize sm:hidden">
                                {client.access_method === 'static' ? 'IP Estática' : 'PPPoE'}
                              </div>
                            </td>
                            <td className="hidden sm:table-cell font-mono text-xs text-muted-foreground">
                              {client.cedula}
                            </td>
                            <td>
                              <code className="text-xs font-mono text-muted-foreground bg-secondary/60 px-1.5 py-0.5 rounded">
                                {client.static_ip?.ip ? client.static_ip.ip : 'PPPoE'}
                              </code>
                            </td>
                            <td className="text-xs text-brand-400 font-medium">
                              {client.plan_activo?.name ? client.plan_activo.name : 'Sin plan'}
                            </td>
                            <td className="text-xs font-mono font-medium text-foreground whitespace-nowrap">{speedOf(client)}</td>
                            <td className="hidden md:table-cell text-xs font-mono font-semibold text-brand-400 whitespace-nowrap">{trafficOf(client)}</td>
                            <td>
                              <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${client.active
                                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                }`}>
                                {client.active ? 'Activo' : 'Suspendido'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Controles de Paginación */}
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between p-1 mt-4">
                      <span className="text-xs text-muted-foreground">
                        Mostrando {paginatedClientsData.items.length} de {paginatedClientsData.total} clientes
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setClientsPage((prev) => Math.max(prev - 1, 1))}
                          disabled={clientsPage === 1}
                          className="btn-secondary py-1.5 px-3 text-xs"
                        >
                          Anterior
                        </button>
                        <span className="text-xs text-foreground font-medium font-mono px-2">
                          Página {clientsPage} de {totalPages}
                        </span>
                        <button
                          onClick={() => setClientsPage((prev) => Math.min(prev + 1, totalPages))}
                          disabled={clientsPage === totalPages}
                          className="btn-secondary py-1.5 px-3 text-xs"
                        >
                          Siguiente
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
  )
}
