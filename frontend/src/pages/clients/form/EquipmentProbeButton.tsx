import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Loader2, Sparkles } from 'lucide-react'
import { probeClientEquipment, type EquipmentProbeResult } from '@/services/clientEquipment'

interface EquipmentProbeButtonProps {
  ip: string
  onResult: (result: EquipmentProbeResult) => void
}

/** Botón "Probar SNMP" de una fila de equipo: lee el equipo y entrega el resultado al formulario. */
export function EquipmentProbeButton({ ip, onResult }: EquipmentProbeButtonProps) {
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const mutation = useMutation({
    mutationFn: () => probeClientEquipment(ip.trim()),
    onSuccess: (result) => {
      setFeedback(
        result.reachable
          ? { type: 'success', text: `Equipo respondió${result.sys_name ? `: ${result.sys_name}` : ''}. Campos vacíos rellenados.` }
          : { type: 'error', text: result.error || 'El equipo no respondió por SNMP.' },
      )
      onResult(result)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setFeedback({ type: 'error', text: detail || 'No se pudo probar el equipo por SNMP.' })
    },
  })

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        disabled={!ip.trim() || mutation.isPending}
        onClick={() => {
          setFeedback(null)
          mutation.mutate()
        }}
        title="Lee el equipo por SNMP y rellena los datos que pueda detectar"
        className="inline-flex items-center gap-1.5 rounded-lg border border-brand-500/40 bg-brand-500/10 px-2.5 py-1.5 text-xs font-semibold text-brand-400 hover:bg-brand-500/20 transition-colors disabled:opacity-50 cursor-pointer"
      >
        {mutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
        {mutation.isPending ? 'Probando...' : 'Probar SNMP'}
      </button>
      {feedback && (
        <p className={`flex items-center gap-1 text-[11px] ${feedback.type === 'success' ? 'text-emerald-400' : 'text-destructive'}`}>
          {feedback.type === 'success' ? <CheckCircle2 className="w-3 h-3 shrink-0" /> : <AlertTriangle className="w-3 h-3 shrink-0" />}
          <span>{feedback.text}</span>
        </p>
      )}
    </div>
  )
}
