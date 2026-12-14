/** Dispositivos separados por tipo (Routers, Balanceadores, APs), con reactivación y eliminación definitiva. */
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Radio, RotateCcw, Router, Server, Shuffle, Trash2 } from 'lucide-react'
import api from '@/services/api'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { PaginationBar } from '@/pages/devices/shared/PaginationBar'
import { DeviceDeleteDialog, type DeviceDeletionOptions, type DeviceKind } from './DeviceDeleteDialog'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

interface Device {
  id: string
  name: string
  ip: string | null
  active: boolean
  site_name?: string | null
  status?: 'online' | 'offline' | 'tunnel_down' | 'degraded' | 'no_internet' | 'unknown' | null
  kind: DeviceKind
  link_mode?: 'ptmp' | 'ptp'
}

const PAGE_SIZE = 5

const PATHS: Record<DeviceKind, string> = {
  router: '/routers',
  balanceador: '/load-balancers',
  ap: '/access-points',
}

const DEVICE_TABS: {
  id: DeviceKind
  label: string
  noun: string
  emptyLabel: string
  icon: React.ComponentType<{ className?: string }>
}[] = [
  { id: 'router', label: 'Routers', noun: 'routers', emptyLabel: 'No hay routers registrados', icon: Router },
  { id: 'balanceador', label: 'Balanceadores', noun: 'balanceadores', emptyLabel: 'No hay balanceadores registrados', icon: Shuffle },
  { id: 'ap', label: 'APs', noun: 'APs', emptyLabel: 'No hay APs registrados', icon: Radio },
]

async function fetchAllDevices(): Promise<Device[]> {
  const kinds: DeviceKind[] = ['router', 'balanceador', 'ap']
  const lists = await Promise.all(
    kinds.map(async (kind) => {
      const { data } = await api.get(PATHS[kind], { params: { include_inactive: true } })
      return (data as Omit<Device, 'kind'>[]).map((device) => ({ ...device, kind }))
    }),
  )
  // Activos primero y, dentro de cada grupo, por nombre.
  return lists.flat().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
}

export function DeviceList({ setStatusMessage }: { setStatusMessage?: StatusSetter }) {
  const queryClient = useQueryClient()
  const [activeKind, setActiveKind] = useState<DeviceKind>('router')
  const [page, setPage] = useState(1)
  const [target, setTarget] = useState<Device | null>(null)

  const { data: devices = [], isLoading, isError } = useQuery({
    queryKey: ['settings-devices'],
    queryFn: fetchAllDevices,
    refetchInterval: 15_000,
  })

  const byKind = useMemo<Record<DeviceKind, Device[]>>(() => {
    const grouped: Record<DeviceKind, Device[]> = { router: [], balanceador: [], ap: [] }
    for (const d of devices) {
      grouped[d.kind].push(d)
    }
    return grouped
  }, [devices])

  const activeTab = DEVICE_TABS.find((t) => t.id === activeKind) ?? DEVICE_TABS[0]
  const activeDevices = byKind[activeKind]
  const totalPages = Math.max(1, Math.ceil(activeDevices.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageRows = activeDevices.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const refresh = () => {
    for (const key of ['settings-devices', 'routers', 'load-balancers', 'access-points', 'map-access-points', 'map-links']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
  }

  const reactivate = useMutation({
    mutationFn: async (device: Device) => {
      await api.post(`${PATHS[device.kind]}/${device.id}/reactivate`)
      return device
    },
    onSuccess: (device) => {
      refresh()
      setStatusMessage?.({ type: 'success', text: `Dispositivo "${device.name}" reactivado.` })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setStatusMessage?.({ type: 'error', text: msg || 'No se pudo reactivar el equipo.' })
    },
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
      return device
    },
    onSuccess: (device) => {
      refresh()
      setTarget(null)
      setStatusMessage?.({ type: 'success', text: `Dispositivo "${device.name}" eliminado definitivamente.` })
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
        <p className="text-muted-foreground text-xs mt-1">
          Activos y desactivados. Desde aquí se reactivan o se eliminan definitivamente.
        </p>
      </div>

      {/* Sub-pestañas separadas igual que en el sidebar */}
      <div className="flex gap-1 p-1 bg-secondary/30 rounded-xl border border-secondary/50 overflow-x-auto">
        {DEVICE_TABS.map(({ id, label, icon: Icon }) => {
          const isActive = activeKind === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => { setActiveKind(id); setPage(1) }}
              className={`flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-all cursor-pointer whitespace-nowrap flex-shrink-0 ${
                isActive
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon className="w-4 h-4 flex-shrink-0" />
              <span>{label}</span>
              <span
                className={`text-[11px] font-mono px-1.5 py-0.5 rounded-full ${
                  isActive
                    ? 'bg-primary/15 text-primary'
                    : 'bg-secondary/60 text-muted-foreground'
                }`}
              >
                {byKind[id].length}
              </span>
            </button>
          )
        })}
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-6 text-muted-foreground text-sm gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Cargando dispositivos...
        </div>
      ) : isError ? (
        <p className="text-sm text-destructive">No se pudo cargar el listado de dispositivos.</p>
      ) : activeDevices.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground text-sm border border-dashed border-border/40 rounded-xl">
          {activeTab.emptyLabel}
        </p>
      ) : (
        <div className="space-y-3">
          <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  {activeKind === 'ap' && <th>Modo</th>}
                  <th>IP</th>
                  <th>Sitio</th>
                  <th>Estado</th>
                  <th>Conexión</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((device) => (
                  <tr key={device.id}>
                    <td className="font-semibold text-foreground">{device.name}</td>
                    {activeKind === 'ap' && (
                      <td>{device.link_mode === 'ptp' ? 'PtP' : 'PtMP'}</td>
                    )}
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

          {activeDevices.length > PAGE_SIZE && (
            <PaginationBar
              page={currentPage}
              pageSize={PAGE_SIZE}
              total={activeDevices.length}
              noun={activeTab.noun}
              onPageChange={setPage}
            />
          )}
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
