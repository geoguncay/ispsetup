import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, Radar, Waypoints } from 'lucide-react'
import api from '@/services/api'
import { MATCHED_BY_LABEL, type DetectedDevice, type InferredUpstream } from './topologyTypes'

interface DetectedDevicesProps {
  routerId: string
  devices: DetectedDevice[]
  inferredUpstream?: InferredUpstream | null
  isAdmin: boolean
}

const MAX_OTHER_ROWS = 50

function describe(device: DetectedDevice): string {
  return [device.platform, device.board].filter(Boolean).join(' · ')
}

/** Equipos que el router ve por descubrimiento de vecinos (y sugerencia por gateway), con acciones de "Conectado a". */
export function DetectedDevices({ routerId, devices, inferredUpstream, isAdmin }: DetectedDevicesProps) {
  const queryClient = useQueryClient()
  const network = devices.filter((d) => d.kind === 'mikrotik')
  const others = devices.filter((d) => d.kind === 'other')

  const apply = useMutation({
    mutationFn: async (device: DetectedDevice) => {
      if (!device.match) return
      // upstream: este router cuelga del equipo detectado; downstream: el detectado cuelga de este.
      const target = device.suggestion === 'upstream' ? routerId : device.match.id
      const body = device.suggestion === 'upstream'
        ? { uplink_type: device.match.type, uplink_id: device.match.id }
        : { uplink_type: 'router', uplink_id: routerId }
      await api.put(`/routers/${target}/uplink`, body)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['router-topology', routerId] })
      queryClient.invalidateQueries({ queryKey: ['router-topology'] })
    },
  })

  const applyInferred = useMutation({
    mutationFn: async (inferred: InferredUpstream) => {
      await api.put(`/routers/${routerId}/uplink`, { uplink_type: inferred.type, uplink_id: inferred.id })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['router-topology', routerId] })
      queryClient.invalidateQueries({ queryKey: ['router-topology'] })
    },
  })

  const detail = ((apply.error ?? applyInferred.error) as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail

  if (devices.length === 0 && !inferredUpstream) return null

  const perPort = new Map<string, number>()
  for (const device of others) perPort.set(device.interfaces[0] ?? '—', (perPort.get(device.interfaces[0] ?? '—') ?? 0) + 1)

  return (
    <div className="glass-card space-y-4 p-5">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Radar className="h-4 w-4" /> Equipos detectados ({devices.length})
      </h3>

      {inferredUpstream && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-400/40 bg-brand-500/10 p-3 text-xs">
          <div className="flex items-start gap-2.5">
            <Waypoints className="mt-0.5 h-4 w-4 shrink-0 text-brand-400" />
            <div>
              <div className="font-semibold text-foreground">
                Posible equipo aguas arriba detectado por gateway: {inferredUpstream.name}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                El gateway <span className="font-mono text-foreground">{inferredUpstream.gateway}</span>
                {inferredUpstream.interface ? <> en <span className="font-mono">{inferredUpstream.interface}</span></> : null}
                {' '}coincide con la red
                {inferredUpstream.lan_name ? <> «{inferredUpstream.lan_name}»</> : null}
                {inferredUpstream.remote_interface ? <> (<span className="font-mono">{inferredUpstream.remote_interface}</span>)</> : null}
                {' '}de este {inferredUpstream.type === 'load_balancer' ? 'balanceador' : 'router'}.
              </div>
            </div>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => applyInferred.mutate(inferredUpstream)}
              disabled={applyInferred.isPending}
              className="btn-primary px-3 py-1.5 text-xs shrink-0"
            >
              {applyInferred.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
              Usar como «Conectado a»
            </button>
          )}
        </div>
      )}

      {network.length > 0 && (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr><th>Equipo</th><th>IP</th><th>Visto en</th><th>En ISPSETUP</th><th /></tr>
            </thead>
            <tbody>
              {network.map((device) => (
                <tr key={`${device.mac}-${device.interfaces.join()}`}>
                  <td>
                    <div className="text-sm font-semibold text-foreground">{device.identity ?? '—'}</div>
                    <div className="text-[11px] text-muted-foreground">{describe(device)}</div>
                  </td>
                  <td className="font-mono text-xs text-muted-foreground">{device.address ?? '—'}</td>
                  <td className="font-mono text-xs text-muted-foreground">{device.interfaces.join(', ')}</td>
                  <td className="text-xs">
                    {device.match ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-emerald-400 font-medium">{device.match.name}</span>
                        {device.matched_by && (
                          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            {MATCHED_BY_LABEL[device.matched_by]}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">No registrado</span>
                    )}
                  </td>
                  <td className="text-right">
                    {device.suggestion && isAdmin && (
                      <button type="button" onClick={() => apply.mutate(device)} disabled={apply.isPending} className="btn-secondary px-3 py-1 text-xs">
                        {apply.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                        {device.suggestion === 'upstream' ? 'Usar como "Conectado a"' : 'Cuelga de este router'}
                      </button>
                    )}
                    {device.suggestion && !isAdmin && (
                      <span className="text-[11px] text-amber-300">
                        {device.suggestion === 'upstream' ? 'Posible equipo aguas arriba' : 'Posible router aguas abajo'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(apply.isError || applyInferred.isError) && <p className="text-xs text-destructive">{detail ?? 'No se pudo guardar la conexión.'}</p>}

      {others.length > 0 && (
        <details className="rounded-lg border border-border/50 bg-secondary/20 p-3">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {others.length} radio{others.length === 1 ? '' : 's'} y CPE detectados
            {' · '}
            {[...perPort].map(([port, count]) => `${port}: ${count}`).join(' · ')}
          </summary>
          <ul className="mt-3 grid gap-1.5 text-xs sm:grid-cols-2">
            {others.slice(0, MAX_OTHER_ROWS).map((device) => (
              <li key={`${device.mac}-${device.interfaces.join()}`} className="flex justify-between gap-2 rounded border border-border/40 px-2 py-1">
                <span className="truncate text-foreground">{device.identity ?? device.address}</span>
                <span className="shrink-0 font-mono text-muted-foreground">{device.platform ?? ''} {device.address ?? ''}</span>
              </li>
            ))}
          </ul>
          {others.length > MAX_OTHER_ROWS && (
            <p className="mt-2 text-[11px] text-muted-foreground">Mostrando {MAX_OTHER_ROWS} de {others.length}.</p>
          )}
        </details>
      )}
    </div>
  )
}
