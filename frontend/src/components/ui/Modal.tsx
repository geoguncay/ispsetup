/**
 * Modal genérico: overlay con panel centrado, encabezado con título y botón de cerrar.
 *
 * Por defecto usa el aspecto de la mayoría de diálogos. Las props de clases (`overlayClassName`,
 * `panelClassName`, `titleClassName`) reemplazan la clase por completo, para conservar el aspecto
 * de los diálogos que ya existen. Para diálogos sin encabezado estándar usa `Overlay`.
 */
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Overlay } from '@/components/ui/Overlay'

const WIDTHS = { md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' } as const

const DEFAULT_OVERLAY = 'fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-10'
const DEFAULT_HEADER = 'flex items-center justify-between p-5 border-b border-border'
const DEFAULT_TITLE = 'text-lg font-semibold text-foreground'
const DEFAULT_CLOSE = 'text-muted-foreground hover:text-foreground transition-colors'
const COMPACT_CLOSE = 'p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer'

export interface ModalProps {
  title: ReactNode
  /** Icono opcional antes del título. */
  icon?: ReactNode
  /** Etiqueta del título: `h2` por defecto. */
  titleAs?: 'h2' | 'h3'
  titleClassName?: string
  onClose: () => void
  children: ReactNode
  /** Ancho del panel cuando no se pasa `panelClassName`. */
  size?: keyof typeof WIDTHS
  overlayClassName?: string
  /** Reemplaza todas las clases del panel (ancho, alto, scroll, borde). */
  panelClassName?: string
  /** Botón de cerrar: `default` (icono grande) o `compact` (botón con fondo al pasar el cursor, icono pequeño). */
  closeVariant?: 'default' | 'compact'
  /** Reemplaza las clases del encabezado (por ejemplo, `shrink-0` en paneles de alto fijo). */
  headerClassName?: string
  /** Encabezado completo a medida (con su propio botón de cerrar). Reemplaza título, icono y cierre. */
  header?: ReactNode
}

export function Modal({
  title,
  icon,
  titleAs = 'h2',
  titleClassName = DEFAULT_TITLE,
  onClose,
  children,
  size = 'lg',
  overlayClassName = DEFAULT_OVERLAY,
  panelClassName,
  closeVariant = 'default',
  headerClassName = DEFAULT_HEADER,
  header,
}: ModalProps) {
  const Heading = titleAs
  const panel = panelClassName ?? `glass-card w-full ${WIDTHS[size]} mx-4 animate-fade-in my-auto`
  const heading = <Heading className={titleClassName}>{title}</Heading>
  return (
    <Overlay overlayClassName={overlayClassName} panelClassName={panel}>
      {header ?? (
        <div className={headerClassName}>
          {icon ? <div className="flex items-center gap-2">{icon}{heading}</div> : heading}
          <button
            type="button"
            onClick={onClose}
            className={closeVariant === 'compact' ? COMPACT_CLOSE : DEFAULT_CLOSE}
            aria-label="Cerrar"
          >
            <X className={closeVariant === 'compact' ? 'w-4 h-4' : 'w-5 h-5'} />
          </button>
        </div>
      )}
      {children}
    </Overlay>
  )
}
