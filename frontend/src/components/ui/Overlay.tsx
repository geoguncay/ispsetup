/**
 * Overlay base: capa fija sobre la app (portal a `document.body`) con un panel centrado.
 * Sirve para diálogos sin encabezado estándar (confirmaciones, formularios a medida).
 * Las clases se pasan completas para conservar el aspecto de cada diálogo.
 */
import type { HTMLAttributes, ReactNode } from 'react'
import { createPortal } from 'react-dom'

const DEFAULT_OVERLAY = 'fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm'

export interface OverlayProps extends HTMLAttributes<HTMLDivElement> {
  overlayClassName?: string
  panelClassName: string
  /** Atributos extra del panel, por ejemplo `role="dialog"` y `aria-label`. */
  panelProps?: HTMLAttributes<HTMLDivElement>
  /** Atributos extra de la capa, por ejemplo `role="dialog"` y `aria-modal`. */
  overlayProps?: HTMLAttributes<HTMLDivElement>
  children: ReactNode
}

export function Overlay({ overlayClassName = DEFAULT_OVERLAY, panelClassName, panelProps, overlayProps, children }: OverlayProps) {
  return createPortal(
    <div className={overlayClassName} {...overlayProps}>
      <div className={panelClassName} {...panelProps}>
        {children}
      </div>
    </div>,
    document.body,
  )
}
