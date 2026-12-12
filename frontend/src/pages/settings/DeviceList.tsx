/** Dispositivos, activos y desactivados, con su eliminación definitiva. */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, RotateCcw, Server, Trash2 } from 'lucide-react'
import api from '@/services/api'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { DeviceDeleteDialog, type DeviceDeletionOptions, type DeviceKind } from './DeviceDeleteDialog'

interface Device {
  id: string
  name: string
  ip: string | null
  active: boolean
  site_name?: string | null
  status?: 'online' | 'offline' | 'tunnel_down' | 'degraded' | 'unknown' | null
  kind: DeviceKind
  link_mode?: 'ptmp' | 'ptp'
}

const PATHS: Record<DeviceKind, string> = {
  router: '/routers',
  balanceador: '/load-balancers',
  ap: '/access-points',
}

async function fetchDevices(includeLoadBalancers: boolean, includeAps: boolean): Promise<Device[]> {
  const kinds: DeviceKind[] = ['router']
  if (includeLoadBalancers) kinds.push('balanceador')
  if (includeAps) kinds.push('ap')
  const lists = await Promise.all(
    kinds.map(async (kind) => {
      const { data } = await api.get(PATHS[kind], { params: { include_inactive: true } })
      return (data as Omit<Device, 'kind'>[]).map((device) => ({ ...device, kind }))
    }),
  )
  // Activos primero y, dentro de cada grupo, por nombre.
  return lists.flat().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
}

export function DeviceList({
  includeLoadBalancers = true,
  includeAps = false,
}: {
  includeLoadBalancers?: boolean
  includeAps?: boolean
}) {
  const queryClient = useQueryClient()
  const [target, setTarget] = useState<Device | null>(null)

  const { data: devices = [], isLoading, isError } = useQuery({
    queryKey: ['settings-devices', includeLoadBalancers, includeAps],
    queryFn: () => fetchDevices(includeLoadBalancers, includeAps),
    refetchInterval: 15_000,
  })

  const refresh = () => {
    for (const key of ['settings-devices', 'routers', 'load-balancers', 'access-points', 'map-access-points', 'map-links']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
  }

  const reactivate = useMutation({
    mutationFn: async (device: Device) => { await api.post(`${PATHS[device.kind]}/${device.id}/reactivate`) },
    onSuccess: refresh,
  })

  /** Dos registros activos del mismo equipo se pisarían: se avisa antes de reactivar. */
  const handleReactivate = (device: Device) => {
    const twin = devices.find((d) => d.active && d.kind === device.kind && d.ip === device.ip)
    const warning = twin ? `\n\nAtención: ${twin.name} ya está activo con la misma IP (${device.ip}).` : ''
    if (confirm(`¿Reactivar ${device.name}?${warning}`)) reactivate.mutate(device)
  }

  const remove = useMutation({
    mutationFn: async ({ device, options }: { device: Device; options: DeviceDeletionOptions }) => {
      await api.delete(`${PATHS[device.kind]}/${device.id}`, {
        params: {
          cleanup_routeros: options.cleanupRouterOs,
          delete_historical_data: options.deleteHistoricalData,
          confirmation: options.confirmation,
        },
        // Limpiar el equipo tarda más que una petición normal.
        timeout: 120_000,
      })
    },
    onSuccess: () => {
      refresh()
      setTarget(null)
    },
  })

  const close = () => { setTarget(null); remove.reset() }

  return (
    <div className="glass-card p-6 space-y-5">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Server className="w-5 h-5 text-brand-400" />
          Dispositivos
        </h3>
        <p className="text-muted-foreground text-xs mt-1">Activos y desactivados. Desde aquí se reactivan o se eliminan definitivamente.</p>
      </div>

      {reactivate.isError && <p role="alert" className="text-sm text-destructive">No se pudo reactivar el equipo.</p>}

      {isLoading ? (
        <div className="flex items-center justify-center py-6 text-muted-foreground text-sm gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Cargando Dispositivos...
        </div>
      ) : isError ? (
        <p className="text-sm text-destructive">No se pudo cargar el listado de Dispositivos.</p>
      ) : devices.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground text-sm border border-dashed border-border/40 rounded-xl">No hay Dispositivos registrados</p>
      ) : (
        <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
          <table className="data-table">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Tipo</th>
                <th>IP</th>
                <th>Sitio</th>
                <th>Estado</th>
                <th>Conexión</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td className="font-semibold text-foreground">{device.name}</td>
                  <td>
                    {device.kind === 'router'
                      ? 'Router'
                      : device.kind === 'balanceador'
                        ? 'Balanceador'
                        : device.link_mode === 'ptp'
                          ? 'AP (PtP)'
                          : 'AP (PtMP)'}
                  </td>
                  <td className="font-mono text-xs text-muted-foreground">{device.ip || '—'}</td>
                  <td className="text-muted-foreground">{device.site_name || '—'}</td>
                  <td>
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${device.active ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-border bg-secondary/40 text-muted-foreground'}`}>
                      {device.active ? 'Activo' : 'Desactivado'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap">
                    {/* Los desactivados no se monitorean. */}
                    {device.active
                      ? <RouterStatusBadge status={device.status ?? 'unknown'} size="sm" />
                      : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {!device.active && (
                      <button
                        type="button"
                        title={`Reactivar ${device.name}`}
                        onClick={() => handleReactivate(device)}
                        disabled={reactivate.isPending}
                        className="mr-2 p-1 text-emerald-400 hover:bg-emerald-500/10 rounded transition-all cursor-pointer disabled:opacity-40"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      title={`Eliminar ${device.name}`}
                      onClick={() => setTarget(device)}
                      className="p-1 text-destructive hover:text-red-400 hover:bg-red-500/10 rounded transition-all cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {target && (
        <DeviceDeleteDialog
          key={target.id}
          kind={target.kind}
          name={target.name}
          active={target.active}
          pending={remove.isPending}
          error={(remove.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail ?? (remove.isError ? 'No se pudo eliminar el equipo' : null)}
          onClose={close}
          onConfirm={(options) => remove.mutate({ device: target, options })}
        />
      )}
    </div>
  )
}
