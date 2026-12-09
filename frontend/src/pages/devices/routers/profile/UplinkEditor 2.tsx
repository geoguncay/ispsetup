import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import api from '@/services/api'
import type { TopologyNeighbor } from './topologyTypes'

interface UplinkEditorProps {
  routerId: string
  current: TopologyNeighbor | null
}

interface Device { id: string; name: string }

const NONE = ''

/** Selector manual de "Conectado a": un balanceador u otro router. No modifica ningún equipo. */
export function UplinkEditor({ routerId, current }: UplinkEditorProps) {
  const queryClient = useQueryClient()
  const currentValue = current ? `${current.type}:${current.id}` : NONE
  const [value, setValue] = useState(currentValue)

  const { data: routers = [] } = useQuery<Device[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })
  const { data: balancers = [] } = useQuery<Device[]>({
    queryKey: ['load-balancers'],
    queryFn: async () => (await api.get('/load-balancers')).data,
  })

  const save = useMutation({
    mutationFn: async () => {
      const [type, id] = value ? value.split(':') : [null, null]
      return api.put(`/routers/${routerId}/uplink`, { uplink_type: type, uplink_id: id })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['router-topology', routerId] })
      queryClient.invalidateQueries({ queryKey: ['router', routerId] })
    },
  })
  const detail = (save.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={value}
          onChange={(event) => { setValue(event.target.value); save.reset() }}
          className="input-field w-auto min-w-[200px] cursor-pointer py-1.5 text-xs"
          aria-label="Conectado a"
        >
          <option value={NONE}>Sin conexión definida</option>
          {balancers.length > 0 && (
            <optgroup label="Balanceadores">
              {balancers.map((b) => <option key={b.id} value={`load_balancer:${b.id}`}>{b.name}</option>)}
            </optgroup>
          )}
          {routers.filter((r) => r.id !== routerId).length > 0 && (
            <optgroup label="Routers">
              {routers.filter((r) => r.id !== routerId).map((r) => <option key={r.id} value={`router:${r.id}`}>{r.name}</option>)}
            </optgroup>
          )}
        </select>
        <button
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending || value === currentValue}
          className="btn-secondary px-3 py-1.5 text-xs"
        >
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar
        </button>
      </div>
      {save.isError && <p className="text-xs text-destructive">{detail ?? 'No se pudo guardar la conexión.'}</p>}
    </div>
  )
}
