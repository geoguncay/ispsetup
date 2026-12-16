/**
 * Diálogo "¿Cuándo se aplica el cambio?" al editar el precio o la velocidad de un plan o servicio con clientes.
 * Muestra el impacto calculado en el servidor (clientes e ingreso mensual) y devuelve el modo elegido.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Info, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { ErrorBox, Modal } from '../shared'
import { apiError, money } from '../format'
import {
  describeValues, firstOfNextMonth, formatDate, tomorrow,
  type ApplyMode, type ApplyOptions, type ChangePreview, type TargetType,
} from './changes'

const ENDPOINT: Record<TargetType, string> = { plan: '/plans', service: '/custom-services' }

interface Option {
  mode: ApplyMode
  label: string
  hint: string
}

export function ApplyChangeDialog({ target, targetId, targetName, oldValues, newValues, pending, error, onCancel, onConfirm }: {
  target: TargetType
  targetId: string
  targetName: string
  oldValues: Record<string, unknown>
  newValues: Record<string, unknown>
  pending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: (options: ApplyOptions) => void
}) {
  const [mode, setMode] = useState<ApplyMode>('next_cycle')
  const [effectiveAt, setEffectiveAt] = useState(firstOfNextMonth())
  const [lockUntil, setLockUntil] = useState<string | null>(null)

  const preview = useQuery<ChangePreview>({
    queryKey: ['change-preview', target, targetId, newValues],
    queryFn: async () => (await api.post(`${ENDPOINT[target]}/${targetId}/change-preview`, newValues)).data,
  })
  const p = preview.data
  const priceChanged = p?.price_changed ?? ('price' in newValues || 'price_includes_tax' in newValues)
  const speedChanged = p?.speed_changed ?? false
  const noun = target === 'plan' ? 'plan' : 'servicio'

  // Solo velocidad: "al terminar el ciclo" y "solo nuevos" no aplican (el perfil del plan es compartido).
  const options: Option[] = [
    ...(priceChanged ? [{
      mode: 'next_cycle' as const,
      label: 'Al terminar el ciclo de cada cliente (recomendado)',
      hint: 'Cada cliente actual paga el precio nuevo desde su siguiente periodo. Los clientes nuevos, desde ya.',
    }] : []),
    {
      mode: 'immediate',
      label: 'Inmediatamente',
      hint: speedChanged
        ? 'El precio nuevo va en la próxima factura de todos y la velocidad se aplica en MikroTik ahora.'
        : 'El precio nuevo va en la próxima factura de todos.',
    },
    {
      mode: 'scheduled',
      label: 'En una fecha',
      hint: 'Nada cambia hasta ese día; ese día se aplica a todos, como «Inmediatamente».',
    },
    ...(priceChanged ? [{
      mode: 'new_clients_only' as const,
      label: 'Solo a clientes nuevos',
      hint: 'Los clientes actuales conservan el precio anterior hasta la fecha que elijas; después pasan al nuevo.',
    }] : []),
  ]
  const selected = options.some((o) => o.mode === mode) ? mode : options[0].mode
  const lockValue = lockUntil ?? p?.default_lock_until ?? ''

  const diff = p ? p.monthly_after - p.monthly_before : 0
  const blocked = Boolean(p?.pending_scheduled)

  const confirm = () => onConfirm({
    apply_mode: selected,
    effective_at: selected === 'scheduled' ? effectiveAt : null,
    price_locked_until: selected === 'new_clients_only' ? lockValue || null : null,
  })

  return (
    <Modal title="¿Cuándo se aplica el cambio?" onClose={onCancel} size="md">
      <div className="p-5 space-y-4">
        <div className="text-sm text-foreground">
          <p className="font-medium">{targetName}</p>
          <ul className="mt-1 text-xs text-muted-foreground space-y-0.5">
            {describeValues(oldValues, newValues).map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>

        {preview.isLoading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="w-3.5 h-3.5 animate-spin" />Calculando el impacto…</p>
        ) : preview.isError ? (
          <ErrorBox message={apiError(preview.error, 'No se pudo calcular el impacto del cambio.')} />
        ) : p && (
          <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-xs space-y-1">
            <p className="text-foreground">
              Este {noun} tiene <strong>{p.affected}</strong> {p.affected === 1 ? 'cliente' : 'clientes'}
              {p.with_agreed_price > 0 && <> · {p.with_agreed_price} con precio pactado, que no cambia</>}.
            </p>
            {priceChanged && (
              <p className="text-muted-foreground">
                Ingreso mensual de estos clientes: {money(p.monthly_before)} → {money(p.monthly_after)}{' '}
                <span className={diff >= 0 ? 'text-emerald-400' : 'text-amber-400'}>
                  ({diff >= 0 ? '+' : '−'}{money(Math.abs(diff))})
                </span>
                {selected === 'new_clients_only' && ' cuando termine el precio conservado'}
                {selected === 'next_cycle' && ' desde su siguiente periodo'}
              </p>
            )}
          </div>
        )}

        {blocked && (
          <ErrorBox message={`Este ${noun} ya tiene un cambio programado. Cancélalo en la tarjeta del ${noun} antes de hacer otro.`} />
        )}

        <fieldset className="space-y-2" disabled={blocked}>
          {options.map((o) => (
            <label
              key={o.mode}
              className={`block rounded-lg border p-3 cursor-pointer transition-colors ${selected === o.mode ? 'border-primary/60 bg-primary/5' : 'border-border/60 hover:border-border'}`}
            >
              <span className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="apply_mode"
                  className="mt-0.5 accent-[var(--color-primary,#6366f1)]"
                  checked={selected === o.mode}
                  onChange={() => setMode(o.mode)}
                />
                <span>
                  <span className="block text-sm text-foreground">{o.label}</span>
                  <span className="block text-[11px] text-muted-foreground mt-0.5">{o.hint}</span>
                </span>
              </span>
              {selected === o.mode && o.mode === 'scheduled' && (
                <span className="mt-2 ml-6 flex items-center gap-2 text-xs text-muted-foreground">
                  <CalendarClock className="w-3.5 h-3.5" />
                  <input type="date" className="input-field py-1 text-xs w-auto" min={tomorrow()} value={effectiveAt}
                         onChange={(e) => setEffectiveAt(e.target.value)} />
                </span>
              )}
              {selected === o.mode && o.mode === 'new_clients_only' && (
                <span className="mt-2 ml-6 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  Conservan el precio hasta
                  <input type="date" className="input-field py-1 text-xs w-auto" min={tomorrow()} value={lockValue}
                         onChange={(e) => setLockUntil(e.target.value)} />
                </span>
              )}
            </label>
          ))}
        </fieldset>

        {speedChanged && selected !== 'scheduled' && selected !== 'immediate' && (
          <p className="flex items-start gap-2 text-[11px] text-sky-300/90 bg-sky-500/10 border border-sky-500/20 rounded-lg p-2.5">
            <Info className="w-3.5 h-3.5 shrink-0 mt-px" />
            La velocidad se aplica a todos ahora: en MikroTik los clientes de un plan comparten el perfil. Para
            aplicarla más adelante, elige «En una fecha».
          </p>
        )}
        {selected === 'scheduled' && effectiveAt && (
          <p className="text-[11px] text-muted-foreground">
            Se aplicará el {formatDate(effectiveAt)} a primera hora. Lo puedes cancelar antes desde la tarjeta del {noun}.
          </p>
        )}

        <ErrorBox message={error} />

        <div className="flex gap-3 border-t border-border/50 pt-4">
          <button type="button" onClick={onCancel} className="btn-secondary flex-1 justify-center">Volver</button>
          <button
            type="button"
            onClick={confirm}
            disabled={pending || blocked || preview.isLoading || (selected === 'scheduled' && !effectiveAt)}
            className="btn-primary flex-1 justify-center"
          >
            {pending && <Loader2 className="w-4 h-4 animate-spin" />}
            {pending ? 'Guardando...' : 'Guardar cambio'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
