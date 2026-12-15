/**
 * Detalle expandible de una alerta: línea de tiempo de estados, notas y seguimiento técnico
 * (tomar, agregar notas, cerrar la revisión con un comentario).
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Hand, Loader2, MessageSquarePlus, RotateCcw } from 'lucide-react'
import {
  REVIEW_LABELS,
  acknowledgeAlert,
  addAlertNote,
  getAlertEvent,
  reviewAlert,
  type AlertEventDetail as Detail,
} from '@/services/alerts'
import { cn, formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'

const DOT: Record<string, string> = {
  critical: 'bg-red-500',
  warning: 'bg-amber-500',
  info: 'bg-sky-500',
  ok: 'bg-emerald-500',
}

function errorText(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, '')
  return fallback
}

export function AlertEventDetailPanel({ eventId }: { eventId: string }) {
  const queryClient = useQueryClient()
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [note, setNote] = useState('')
  const [closing, setClosing] = useState(false)
  const [closeNote, setCloseNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const { data, isLoading } = useQuery({ queryKey: ['alert-event', eventId], queryFn: () => getAlertEvent(eventId) })

  const onDone = (updated: Detail) => {
    queryClient.setQueryData(['alert-event', eventId], updated)
    queryClient.invalidateQueries({ queryKey: ['alert-events'] })
    queryClient.invalidateQueries({ queryKey: ['alert-summary'] })
    setError(null)
  }
  const onError = (err: unknown) => setError(errorText(err, 'No se pudo guardar.'))

  const take = useMutation({ mutationFn: () => acknowledgeAlert(eventId), onSuccess: onDone, onError })
  const addNote = useMutation({
    mutationFn: () => addAlertNote(eventId, note.trim()),
    onSuccess: (d) => { onDone(d); setNote('') },
    onError,
  })
  const review = useMutation({
    mutationFn: (status: 'reviewed' | 'in_progress') => reviewAlert(eventId, status, status === 'reviewed' ? closeNote.trim() : undefined),
    onSuccess: (d) => { onDone(d); setClosing(false); setCloseNote('') },
    onError,
  })

  if (isLoading || !data) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground p-4">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Cargando detalle...
      </div>
    )
  }

  const timeline = data.timeline ?? []
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 p-4 bg-secondary/10">
      {/* Línea de tiempo */}
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Línea de tiempo</h4>
        {timeline.length === 0 ? (
          <p className="text-xs text-muted-foreground">Sin cambios de estado registrados.</p>
        ) : (
          <ol className="relative border-l border-border/60 ml-1.5 space-y-3">
            {timeline.map((t, i) => (
              <li key={`${t.at}-${i}`} className="ml-4">
                <span className={cn('absolute -left-[5px] mt-1 w-2.5 h-2.5 rounded-full', DOT[t.severity ?? 'warning'] ?? 'bg-amber-500')} />
                <p className="text-sm text-foreground">{t.label}</p>
                <p className="text-[11px] text-muted-foreground">{formatDateTime(t.at, dateFormat, timeFormat, { seconds: true })}</p>
              </li>
            ))}
          </ol>
        )}
        {data.message && (
          <details className="mt-4 text-xs text-muted-foreground">
            <summary className="cursor-pointer">Mensaje enviado</summary>
            <pre className="mt-2 whitespace-pre-wrap font-sans bg-background/40 rounded-lg p-3 border border-border/40">
              {data.message.replace(/<[^>]+>/g, '')}
            </pre>
          </details>
        )}
      </div>

      {/* Seguimiento técnico */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Seguimiento</h4>
          <span className={cn(
            'text-[11px] px-2 py-0.5 rounded border',
            data.review_status === 'reviewed' && 'border-emerald-500/30 text-emerald-400',
            data.review_status === 'in_progress' && 'border-sky-500/30 text-sky-400',
            data.review_status === 'pending' && 'border-amber-500/30 text-amber-400',
          )}
          >
            {REVIEW_LABELS[data.review_status]}
          </span>
        </div>

        {data.acknowledged_by && (
          <p className="text-xs text-muted-foreground">
            Tomada por <span className="text-foreground">{data.acknowledged_by}</span>
            {data.acknowledged_at && ` · ${formatDateTime(data.acknowledged_at, dateFormat, timeFormat)}`}
          </p>
        )}
        {data.review_status === 'reviewed' && (
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs">
            <p className="text-emerald-400 font-medium flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" /> Revisada por {data.reviewed_by}
              {data.reviewed_at && ` · ${formatDateTime(data.reviewed_at, dateFormat, timeFormat)}`}
            </p>
            {data.review_note && <p className="text-foreground mt-1 whitespace-pre-wrap">{data.review_note}</p>}
          </div>
        )}

        {data.notes.length > 0 && (
          <ul className="space-y-2">
            {data.notes.map((n) => (
              <li key={n.id} className="rounded-lg border border-border/50 bg-background/40 p-2.5 text-xs">
                <p className="text-foreground whitespace-pre-wrap">{n.text}</p>
                <p className="text-[11px] text-muted-foreground mt-1">
                  {n.user_name} · {formatDateTime(n.created_at, dateFormat, timeFormat)}
                </p>
              </li>
            ))}
          </ul>
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}

        <form
          onSubmit={(e) => { e.preventDefault(); if (note.trim()) addNote.mutate() }}
          className="flex gap-2"
        >
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Agregar nota (qué se revisó, a quién se llamó...)"
            maxLength={2000}
            className="input-field text-xs"
          />
          <button type="submit" disabled={!note.trim() || addNote.isPending} className="btn-secondary text-xs px-3 shrink-0" title="Agregar nota">
            {addNote.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MessageSquarePlus className="w-3.5 h-3.5" />}
          </button>
        </form>

        {closing ? (
          <form
            onSubmit={(e) => { e.preventDefault(); review.mutate('reviewed') }}
            className="space-y-2 rounded-lg border border-border/60 p-3"
          >
            <label className="text-xs font-medium text-foreground block">¿Qué se hizo? (cierra la revisión)</label>
            <textarea
              value={closeNote}
              onChange={(e) => setCloseNote(e.target.value)}
              rows={2}
              maxLength={2000}
              required
              placeholder="Ej.: se reinició el AP y se ajustó la alineación"
              className="input-field text-xs resize-none py-2"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setClosing(false)} className="btn-secondary text-xs px-3 py-1.5">Cancelar</button>
              <button type="submit" disabled={!closeNote.trim() || review.isPending} className="btn-primary text-xs px-3 py-1.5">
                {review.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Cerrar revisión
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {data.review_status !== 'reviewed' && (
              <>
                <button type="button" onClick={() => take.mutate()} disabled={take.isPending} className="btn-secondary text-xs px-3 py-1.5">
                  <Hand className="w-3.5 h-3.5" /> {data.acknowledged_by ? 'Tomarla yo' : 'Tomar'}
                </button>
                <button type="button" onClick={() => setClosing(true)} className="btn-primary text-xs px-3 py-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Marcar revisada
                </button>
              </>
            )}
            {data.review_status === 'reviewed' && (
              <button type="button" onClick={() => review.mutate('in_progress')} disabled={review.isPending} className="btn-secondary text-xs px-3 py-1.5">
                <RotateCcw className="w-3.5 h-3.5" /> Reabrir revisión
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
