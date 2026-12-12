/**
 * LoadBalancerPage — Gestión de balanceadores de carga (clonado de RouterPage).
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { RefreshCw, Shuffle, PlusCircle, Settings } from 'lucide-react'
import api from '@/services/api'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import { LoadBalancerFormDialog } from '@/pages/devices/load-balancers/LoadBalancerFormDialog'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { useAuthStore } from '@/stores/authStore'
import { formatUptime } from '@/lib/utils'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'

interface LoadBalancer {
  id: string
  name: string
  ip: string
  api_port: number
  api_username: string
  active: boolean
  hw_model: string | null
  notes: string | null
  latitude: number | null
  longitude: number | null
  site_id?: string | null
  site_name?: string | null
  zerotier_node_id?: string | null
  status?: 'online' | 'offline' | 'tunnel_down' | 'unknown' | null
  uptime?: string | null
  ros_version?: string | null
}

async function fetchLoadBalancers(): Promise<LoadBalancer[]> {
  const { data } = await api.get('/load-balancers')
  return data
}

async function deleteLoadBalancer(id: string): Promise<void> {
  await api.delete(`/load-balancers/${id}`)
}

export function LoadBalancerPage() {
  const { user } = useAuthStore()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const isAdmin = user?.role === 'admin'

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingLoadBalancer, setEditingLoadBalancer] = useState<LoadBalancer | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null)

  const { data: deviceModules, isLoading: loadingModules } = useQuery({
    queryKey: ['device-modules-settings'],
    queryFn: getDeviceModulesSettings,
  })
  const lbEnabled = deviceModules?.devices_load_balancers_enabled === true

  const { data: loadBalancers = [], isLoading } = useQuery({
    queryKey: ['load-balancers'],
    queryFn: fetchLoadBalancers,
    enabled: lbEnabled,
    refetchInterval: 15_000,
  })

  const deleteMutation = useMutation({
    mutationFn: deleteLoadBalancer,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
      setConfirmDelete(null)
      setDeleteErrorMessage(null)
    },
    onError: (err: unknown) => {
      const errorResponse = err as { response?: { data?: { detail?: string } } }
      setDeleteErrorMessage(errorResponse?.response?.data?.detail || 'Error al eliminar el balanceador.')
    },
  })

  const openAddDialog = () => {
    setEditingLoadBalancer(null)
    setDialogOpen(true)
  }

  const openEditDialog = (lb: LoadBalancer) => {
    setEditingLoadBalancer(lb)
    setDialogOpen(true)
  }

  if (loadingModules) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando...</span>
        </div>
      </div>
    )
  }

  if (!lbEnabled) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12 animate-fade-in">
        <Shuffle className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
        <h2 className="text-lg font-semibold text-foreground mb-2">Módulo de Balanceadores desactivado</h2>
        <p className="text-sm text-muted-foreground mb-6">
          El apartado de Balanceadores de carga está oculto. Un administrador puede activarlo en{' '}
          <strong>Ajustes → Dispositivos</strong>.
        </p>
        {isAdmin && (
          <button onClick={() => navigate('/settings')} className="btn-primary mx-auto">
            <Settings className="w-4 h-4" />
            Ir a Ajustes
          </button>
        )}
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando balanceadores...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Shuffle className="w-6 h-6 text-amber-400" />
            Balanceadores de Carga
          </h1>
        </div>
        <div className="flex items-center gap-3">
          {isAdmin && (
            <button
              id="add-load-balancer"
              onClick={openAddDialog}
              className="w-full sm:w-auto bg-primary hover:bg-primary-hover text-primary-foreground font-semibold px-4 py-2.5 rounded-lg flex items-center justify-center gap-2 transition-all shadow-lg shadow-primary/20 cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              Agregar balanceador
            </button>
          )}
        </div>
      </div>

      {/* ── Tabla de balanceadores ── */}
      {loadBalancers.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Shuffle className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin balanceadores registrados</h3>
          <p className="text-muted-foreground text-sm mb-6">
            Agrega tu primer balanceador de carga MikroTik (RB o CCR) para comenzar.
          </p>
          {isAdmin && (
            <button onClick={openAddDialog} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primer balanceador
            </button>
          )}
        </div>
      ) : (
        <div className="glass-card overflow-hidden">
          <table className="data-table">
            <thead>
              <tr>
                <th>Balanceador</th>
                <th>Sitio</th>
                <th className="hidden md:table-cell">IP / Host</th>
                <th className="hidden lg:table-cell">Versión ROS</th>
                <th className="hidden lg:table-cell">Uptime</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {loadBalancers.map((lb) => (
                <tr
                  key={lb.id}
                  onClick={() => navigate(`/load-balancers/${lb.id}`)}
                  className="group cursor-pointer hover:bg-secondary/40 transition-colors"
                >
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 bg-amber-900/30 rounded-lg flex items-center justify-center border border-amber-800/40">
                        <Shuffle className="w-4 h-4 text-amber-400" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground text-sm">{lb.name}</p>
                        {lb.hw_model && (
                          <p className="text-xs text-muted-foreground">{lb.hw_model}</p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>
                    {lb.site_name ? (
                      <span className="inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded bg-brand-500/10 text-brand-400 border border-brand-500/20">
                        {lb.site_name}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground italic">Sin Sitio</span>
                    )}
                  </td>
                  <td className="hidden md:table-cell">
                    <code className="text-xs bg-secondary/50 px-2 py-1 rounded text-muted-foreground font-mono">
                      {lb.ip}:{lb.api_port}
                    </code>
                  </td>
                  <td className="hidden lg:table-cell">
                    <span className="text-xs text-muted-foreground font-mono">
                      {lb.ros_version ?? '—'}
                    </span>
                  </td>
                  <td className="hidden lg:table-cell">
                    <span className="text-xs text-muted-foreground">
                      {formatUptime(lb.uptime)}
                    </span>
                  </td>
                  <td>
                    <RouterStatusBadge status={lb.status ?? 'unknown'} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Dialog crear/editar ── */}
      <LoadBalancerFormDialog
        open={dialogOpen}
        onClose={() => { setDialogOpen(false); setEditingLoadBalancer(null) }}
        loadBalancer={editingLoadBalancer}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
          setDialogOpen(false)
          setEditingLoadBalancer(null)
        }}
        onDelete={(id) => setConfirmDelete(id)}
      />

      {/* ── Confirmación de eliminación ── */}
      <DeactivateDeviceDialog
        open={Boolean(confirmDelete)}
        kind="balanceador"
        error={deleteErrorMessage}
        isPending={deleteMutation.isPending}
        onCancel={() => { setConfirmDelete(null); setDeleteErrorMessage(null) }}
        onConfirm={() => { if (confirmDelete) deleteMutation.mutate(confirmDelete) }}
      />
    </div>
  )
}
