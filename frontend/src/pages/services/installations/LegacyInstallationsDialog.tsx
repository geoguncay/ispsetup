/**
 * LegacyInstallationsDialog — pasa las instalaciones del sistema anterior (servicios de pago único) a tipos de
 * instalación y a instalaciones de cada cliente (Fase 7). Primero muestra qué cambiaría; las facturas no se
 * tocan.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { Badge, Checkbox, ErrorBox, Modal } from '../shared'
import { apiError, money } from '../format'

export interface LegacyService {
  id: string
  name: string
  price: number
  price_includes_tax: boolean
  active: boolean
  suggested: boolean
  pending_clients: number
  charged_invoices: number
  type_exists: boolean
}

interface ConvertResult {
  service_id: string
  name: string
  type_created: boolean
  pending_created: number
  charged_created: number
  deactivated: boolean
  skipped: { client_id: string; client_name: string; reason: string }[]
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function LegacyInstallationsDialog({ services, onClose }: { services: LegacyService[]; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(services.filter((s) => s.suggested && (s.pending_clients || s.charged_invoices)).map((s) => s.id)),
  )
  const [deactivate, setDeactivate] = useState(true)
  const [preview, setPreview] = useState<ConvertResult[] | null>(null)
  const [done, setDone] = useState<ConvertResult[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = useMutation({
    mutationFn: async (dryRun: boolean) => (await api.post<ConvertResult[]>('/installation-types/legacy/convert', {
      service_ids: [...selected], deactivate, dry_run: dryRun,
    })).data,
    onSuccess: (data, dryRun) => {
      setError(null)
      if (dryRun) {
        setPreview(data)
        return
      }
      setDone(data)
      queryClient.invalidateQueries({ queryKey: ['installation-types'] })
      queryClient.invalidateQueries({ queryKey: ['installation-types-legacy'] })
      queryClient.invalidateQueries({ queryKey: ['custom-services'] })
    },
    onError: (err) => setError(apiError(err, 'No se pudo convertir')),
  })

  const toggle = (id: string) => {
    setPreview(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const results = done ?? preview
  return (
    <Modal title="Traer instalaciones del sistema anterior" onClose={onClose} size="xl">
      <div className="space-y-4 text-sm">
        <p className="text-xs text-muted-foreground">
          Antes, la instalación era un servicio de pago único. Al convertirlo se crea un tipo de instalación pagada,
          sin permanencia, con el mismo precio. Los clientes que aún no la pagaron quedan con su instalación por
          facturar (y se les quita el servicio, para no cobrarla dos veces); las que ya se facturaron quedan
          registradas como facturadas. Las facturas no cambian.
        </p>

        {!done && (
          <div className="space-y-2">
            {services.map((s) => (
              <label key={s.id} className="flex items-center gap-3 rounded-lg border border-border/60 p-3 cursor-pointer hover:bg-secondary/30">
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} className="w-4 h-4" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-foreground">{s.name}</span>
                    <span className="text-xs text-muted-foreground">{money(s.price)}{s.price_includes_tax ? '' : ' + IVA'}</span>
                    {s.suggested && <Badge tone="blue">Parece instalación</Badge>}
                    {!s.active && <Badge tone="slate">Inactivo</Badge>}
                    {s.type_exists && <Badge tone="slate">Ya existe el tipo</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {plural(s.pending_clients, 'cliente por facturar', 'clientes por facturar')} ·{' '}
                    {plural(s.charged_invoices, 'factura por registrar', 'facturas por registrar')}
                  </div>
                </div>
              </label>
            ))}
            <Checkbox
              label="Desactivar el servicio al terminar"
              hint="Solo si ya no queda asignado a ningún cliente. Así no se vuelve a ofrecer como servicio."
              checked={deactivate}
              onChange={(e) => { setDeactivate(e.target.checked); setPreview(null) }}
            />
          </div>
        )}

        {results && (
          <div className="rounded-lg border border-border/60 divide-y divide-border/60">
            <div className="px-3 py-2 text-xs font-semibold text-foreground">
              {done ? 'Convertido' : 'Esto es lo que se hará'}
            </div>
            {results.map((r) => (
              <div key={r.service_id} className="px-3 py-2 text-xs space-y-1">
                <div className="font-medium text-foreground">{r.name}</div>
                <ul className="text-muted-foreground list-disc pl-4 space-y-0.5">
                  <li>{r.type_created ? 'Tipo de instalación nuevo' : 'Usa el tipo de instalación que ya existe'}</li>
                  <li>{plural(r.pending_created, 'instalación por facturar', 'instalaciones por facturar')}</li>
                  <li>{plural(r.charged_created, 'instalación ya facturada', 'instalaciones ya facturadas')}</li>
                  {r.deactivated && <li>El servicio queda inactivo</li>}
                </ul>
                {r.skipped.length > 0 && (
                  <div className="text-amber-400">
                    {r.skipped.map((s) => <div key={s.client_id}>{s.client_name}: {s.reason}</div>)}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <ErrorBox message={error} />

        <div className="flex gap-3 border-t border-border/50 pt-4">
          <button type="button" onClick={onClose} className="btn-secondary flex-1 justify-center">
            {done ? 'Cerrar' : 'Cancelar'}
          </button>
          {!done && (
            preview ? (
              <button type="button" disabled={run.isPending} onClick={() => run.mutate(false)} className="btn-primary flex-1 justify-center">
                {run.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                Convertir
              </button>
            ) : (
              <button type="button" disabled={run.isPending || selected.size === 0} onClick={() => run.mutate(true)} className="btn-primary flex-1 justify-center">
                {run.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                Ver qué cambia
              </button>
            )
          )}
        </div>
      </div>
    </Modal>
  )
}
