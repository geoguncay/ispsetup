/**
 * GeoContextMenu — Pin y tarjeta flotante contextual al hacer clic derecho en el mapa de radio.
 */
import { useEffect, useState } from 'react'
import { Marker, Popup } from 'react-leaflet'
import { ArrowLeftRight, Check, Copy, Radio, X } from 'lucide-react'
import { nocContextPinIcon } from './nocIcons'

interface Props {
  position: { lat: number; lng: number }
  isLight: boolean
  onClose: () => void
  onQuickAddAp: (lat: number, lng: number) => void
  onQuickAddPtp: (lat: number, lng: number) => void
}

export function GeoContextMenu({ position, isLight, onClose, onQuickAddAp, onQuickAddPtp }: Props) {
  const [copiedCoords, setCopiedCoords] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleCopyCoords = () => {
    const text = `${position.lat.toFixed(6)},${position.lng.toFixed(6)}`
    navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedCoords(true)
    window.setTimeout(() => setCopiedCoords(false), 1600)
  }

  return (
    <>
      <Marker
        position={[position.lat, position.lng]}
        icon={nocContextPinIcon()}
        interactive={false}
        zIndexOffset={950}
      />
      <Popup
        key={`${position.lat.toFixed(6)},${position.lng.toFixed(6)}`}
        position={[position.lat, position.lng]}
        offset={[0, -16]}
        closeButton={false}
        autoClose={false}
        closeOnClick={false}
        autoPan
        className="noc-context-popup"
      >
        <div className="min-w-[238px] px-3.5 py-3">
          <div
            className={`flex items-center justify-between gap-3 border-b pb-2.5 ${
              isLight ? 'border-slate-200' : 'border-border/70'
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                handleCopyCoords()
              }}
              className={`group flex items-center gap-1.5 font-mono text-xs font-medium hover:text-primary transition-colors ${
                isLight ? 'text-slate-800' : 'text-foreground'
              }`}
              title="Copiar coordenadas"
            >
              <span>
                {position.lat.toFixed(6)},{position.lng.toFixed(6)}
              </span>
              {copiedCoords ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy
                  className={`h-3 w-3 opacity-70 group-hover:opacity-100 ${
                    isLight ? 'text-slate-400' : 'text-muted-foreground'
                  }`}
                />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
              }}
              className={`rounded-md p-0.5 transition-colors ${
                isLight
                  ? 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                  : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
              }`}
              title="Cerrar"
              aria-label="Cerrar"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-1 pt-2.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
                onQuickAddAp(position.lat, position.lng)
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                isLight
                  ? 'text-slate-700 hover:bg-orange-50 hover:text-orange-700'
                  : 'text-foreground hover:bg-orange-500/15 hover:text-orange-300'
              }`}
            >
              <Radio className="h-3.5 w-3.5 text-orange-500 shrink-0" />
              <span>Agregar AP</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
                onQuickAddPtp(position.lat, position.lng)
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                isLight
                  ? 'text-slate-700 hover:bg-teal-50 hover:text-teal-700'
                  : 'text-foreground hover:bg-teal-500/15 hover:text-teal-300'
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-teal-500 shrink-0" />
              <span>Agregar PtP</span>
            </button>
          </div>
        </div>
      </Popup>
    </>
  )
}
