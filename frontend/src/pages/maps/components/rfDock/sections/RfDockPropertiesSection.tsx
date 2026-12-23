/**
 * Barra de propiedades del enlace (edición de tipo y etiqueta).
 */
import { Dispatch, SetStateAction } from 'react'
import { Activity, Save } from 'lucide-react'
import { LINK_KIND_LABEL, type LinkKind, type SnapshotLink } from '../../../types'
interface RfDockPropertiesSectionProps {
  link: SnapshotLink | null | undefined
  linkDirty: boolean
  linkKind: LinkKind
  linkLabel: string
  minimized: boolean
  onMaterializeLink: ((link: SnapshotLink) => void) | undefined
  onUpdateLink: ((id: string, patch: { kind?: LinkKind; label?: string | null }) => void) | undefined
  saving: boolean
  setLinkKind: Dispatch<SetStateAction<LinkKind>>
  setLinkLabel: Dispatch<SetStateAction<string>>
  showProperties: boolean
}

export function RfDockPropertiesSection({ link, linkDirty, linkKind, linkLabel, minimized, onMaterializeLink, onUpdateLink, saving, setLinkKind, setLinkLabel, showProperties }: RfDockPropertiesSectionProps) {
  return (
    <>
      {/* Barra inline de propiedades del enlace (solo cuando el usuario pulsa "Propiedades") */}
      {!minimized && showProperties && link && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 bg-[#121723] px-4 py-2.5 text-xs">
          {!link.derived && onUpdateLink ? (
            <>
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Tipo:</span>
                <select
                  value={linkKind}
                  onChange={(e) => setLinkKind(e.target.value as LinkKind)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white cursor-pointer"
                >
                  {(Object.keys(LINK_KIND_LABEL) as LinkKind[]).map((k) => (
                    <option key={k} value={k}>
                      {LINK_KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-1 min-w-[200px] items-center gap-2">
                <span className="text-slate-400">Etiqueta:</span>
                <input
                  value={linkLabel}
                  onChange={(e) => setLinkLabel(e.target.value)}
                  placeholder="Ej. SFP1 · 10G / PtP 5.8 GHz"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white"
                />
              </div>
              {linkDirty && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onUpdateLink(link.id, { kind: linkKind, label: linkLabel.trim() || null })}
                  className="btn-primary py-1 px-3 text-xs"
                >
                  <Save className="h-3.5 w-3.5" /> Guardar
                </button>
              )}
            </>
          ) : (
            link.derived &&
            onMaterializeLink && (
              <div className="flex flex-wrap flex-1 items-center justify-between gap-2">
                <span className="text-slate-400">
                  Enlace automático generado por asignación de equipo. Guárdalo para editar su tipo o etiqueta.
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onMaterializeLink(link)}
                  className="btn-secondary py-1 px-3 text-xs"
                >
                  <Activity className="h-3.5 w-3.5" /> Guardar como editable
                </button>
              </div>
            )
          )}
        </div>
      )}
    </>
  )
}
