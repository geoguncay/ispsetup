/**
 * Aviso de trazado PtP y notificación discreta (toast).
 */
import { type GeoTool } from '../../geo/GeoMapView'
interface WorkspaceOverlaysSectionProps {
  cancelDrafts: () => void
  presentation: boolean
  draftApPos: { lat: number; lng: number } | null
  draftStationPos: { lat: number; lng: number } | null
  geoTool: GeoTool
  toast: { kind: 'ok' | 'err'; text: string } | null
}

export function WorkspaceOverlaysSection({ cancelDrafts, presentation, draftApPos, draftStationPos, geoTool, toast }: WorkspaceOverlaysSectionProps) {
  return (
    <>
        {/* Aviso interactivo para trazado PtP */}
        {!presentation && geoTool === 'add-ptp' && !draftStationPos && (
          <div className="absolute top-[60px] sm:top-[68px] left-1/2 z-[560] -translate-x-1/2 flex flex-wrap items-center justify-center gap-2 w-[calc(100%-1.5rem)] sm:w-auto max-w-md rounded-2xl sm:rounded-full border border-teal-500/40 bg-slate-950/90 px-3.5 sm:px-4 py-1.5 text-center sm:text-left text-xs font-medium text-teal-200 shadow-lg backdrop-blur-md">
            <span>
              {!draftApPos
                ? 'Paso 1/2: Haz clic en el mapa para ubicar el AP del enlace PtP.'
                : 'Paso 2/2: Haz clic en el mapa para ubicar la antena estación.'}
            </span>
            <button
              type="button"
              onClick={cancelDrafts}
              className="rounded-full bg-teal-500/20 px-2 py-0.5 text-[11px] font-semibold text-teal-100 hover:bg-teal-500/35 transition-colors"
            >
              Cancelar (Esc)
            </button>
          </div>
        )}

        {/* Notificación discreta (toast) */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-[1100] rounded-xl border px-4 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md animate-fade-in ${
              toast.kind === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                : 'border-red-500/40 bg-red-500/15 text-red-200'
            }`}
          >
            {toast.text}
          </div>
        )}
    </>
  )
}
