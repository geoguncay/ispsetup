/**
 * Encabezado del panel de perfil RF con métricas, estado Fresnel y acciones.
 */
import { Dispatch, SetStateAction } from 'react'
import { ArrowLeft, ChevronDown, Radio, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { formatBps, formatDistance, LINK_KIND_COLOR, LINK_KIND_LABEL, type SnapshotLink } from '../../../types'
import type { DockProfile } from '../rfDockTypes'
interface RfDockHeaderSectionProps {
  channelWidth: number
  distanceM: number
  freqMhz: number
  link: SnapshotLink | null | undefined
  liveCcq: number | null | undefined
  liveRxBps: number | null | undefined
  liveTxBps: number | null | undefined
  minimized: boolean
  onBackToInspector: (() => void) | undefined
  onClose: () => void
  onDeleteLink: ((id: string) => void) | undefined
  profile: DockProfile
  saving: boolean
  setMinimized: Dispatch<SetStateAction<boolean>>
  setShowProperties: Dispatch<SetStateAction<boolean>>
  showProperties: boolean
}

export function RfDockHeaderSection({ channelWidth, distanceM, freqMhz, link, liveCcq, liveRxBps, liveTxBps, minimized, onBackToInspector, onClose, onDeleteLink, profile, saving, setMinimized, setShowProperties, showProperties }: RfDockHeaderSectionProps) {
  return (
    <>
      {/* Encabezado unificado con métricas SNMP, estado Fresnel y acciones del enlace */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 px-3 sm:px-4 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          {onBackToInspector && (
            <button
              type="button"
              onClick={onBackToInspector}
              className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
              title="Volver al inspector del AP"
            >
              <ArrowLeft className="h-3 w-3" /> Inspector
            </button>
          )}
          <Radio className="h-3.5 w-3.5 text-sky-400 shrink-0" />
          <span>{link?.label || (link ? LINK_KIND_LABEL[link.kind] : 'Perfil RF y Zona de Fresnel')}</span>
          {link && (
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
              style={{ backgroundColor: `${LINK_KIND_COLOR[link.kind]}cc` }}
            >
              {link.derived ? 'Automático' : LINK_KIND_LABEL[link.kind]}
            </span>
          )}
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300">
            {formatDistance(distanceM)} · {freqMhz} MHz / {channelWidth} MHz
          </span>
          {liveCcq != null && (
            <span className="hidden sm:inline-flex rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
              CCQ {liveCcq.toFixed(0)}%
            </span>
          )}
          {(liveRxBps != null || liveTxBps != null) && (
            <span className="hidden sm:inline-flex rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-sky-300">
              ↓{formatBps(liveRxBps)} {liveTxBps != null ? `· ↑${formatBps(liveTxBps)}` : ''}
            </span>
          )}
          {profile.losBlocked ? (
            <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-300">
              Obstrucción de línea de vista
            </span>
          ) : profile.fresnelWarn ? (
            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              Despeje Fresnel &lt; 60%
            </span>
          ) : (
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              Línea de vista despejada
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {link && (
            <button
              type="button"
              onClick={() => {
                setMinimized(false)
                setShowProperties((v) => !v)
              }}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                showProperties
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700 hover:text-white'
              }`}
              title="Editar tipo, etiqueta o eliminar enlace"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span className="hidden sm:inline">Propiedades</span>
            </button>
          )}
          {link && !link.derived && onDeleteLink && (
            <button
              type="button"
              disabled={saving}
              onClick={() => onDeleteLink(link.id)}
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-1 text-red-400 hover:bg-red-500/20 disabled:opacity-50"
              title="Eliminar enlace"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title={minimized ? 'Expandir panel' : 'Minimizar panel'}
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${minimized ? 'rotate-180' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </>
  )
}
