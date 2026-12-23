/**
 * Modal de configuración avanzada de ráfaga.
 */
import { Dispatch, SetStateAction } from 'react'
import { X, SlidersHorizontal } from 'lucide-react'
import { type FieldErrors, UseFormRegister, UseFormSetValue } from 'react-hook-form'
import { BurstEditor } from '../BurstEditor'
import { Overlay } from '@/components/ui/Overlay'
import { PlanFormData } from '../planModel'
interface PlansAdvancedSectionProps {
  advancedModalOpen: boolean
  dialogOpen: boolean
  errors: FieldErrors<PlanFormData>
  register: UseFormRegister<PlanFormData>
  setAdvancedModalOpen: Dispatch<SetStateAction<boolean>>
  setValue: UseFormSetValue<PlanFormData>
  watchBurst: Pick<PlanFormData, 'burst_limit_down_kbps' | 'burst_limit_up_kbps' | 'burst_threshold_down_kbps' | 'burst_threshold_up_kbps' | 'burst_time_seconds'>
  watchDownKbps: PlanFormData['speed_down_kbps']
  watchUpKbps: PlanFormData['speed_up_kbps']
}

export function PlansAdvancedSection({ advancedModalOpen, dialogOpen, errors, register, setAdvancedModalOpen, setValue, watchBurst, watchDownKbps, watchUpKbps }: PlansAdvancedSectionProps) {
  return (
    <>
      {dialogOpen && advancedModalOpen && (
          <Overlay overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-10" panelClassName="glass-card w-full max-w-2xl mx-4 animate-fade-in my-auto">
            <div className="flex items-center justify-between p-5 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                <SlidersHorizontal className="w-4.5 h-4.5 text-brand-400" />
                Ráfaga (burst)
              </h2>
              <button type="button" onClick={() => setAdvancedModalOpen(false)} className="text-muted-foreground hover:text-foreground transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-6">
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-400">
                La ráfaga se aplica a los clientes con IP estática (colas simples) y a los PPPoE (perfil PPP).
                Con PCQ o sin control de velocidad en el router no se aplica.
              </p>
              <BurstEditor
                register={register}
                setValue={setValue}
                values={watchBurst}
                speedDownKbps={Number(watchDownKbps)}
                speedUpKbps={Number(watchUpKbps)}
              />
              {errors.burst_time_seconds?.message && (
                <p className="text-xs text-destructive">{String(errors.burst_time_seconds.message)}</p>
              )}
            </div>
            <div className="flex gap-3 border-t border-border/50 p-5">
              <button type="button" onClick={() => setAdvancedModalOpen(false)} className="btn-primary flex-1 justify-center">Listo</button>
            </div>
        </Overlay>
      )}

    </>
  )
}
