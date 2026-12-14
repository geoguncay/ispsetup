/**
 * ExportModal — Exporta el Mapa Geográfico, Lienzo de Topología o Vista Dividida a PNG, SVG o PDF corporativo.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { toPng, toSvg } from 'html-to-image'
import { jsPDF } from 'jspdf'
import { Download, FileCode2, FileImage, FileText, Loader2, X } from 'lucide-react'
import type { ViewMode } from '../types'

interface Props {
  open: boolean
  onClose: () => void
  stageRef: React.RefObject<HTMLDivElement | null>
  companyName: string
  defaultTitle: string
  viewMode: ViewMode
  statsSummary: string
  backgroundColor?: string
}

type ExportFormat = 'png' | 'svg' | 'pdf'

function downloadDataUrl(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

export function ExportModal({
  open,
  onClose,
  stageRef,
  companyName,
  defaultTitle,
  viewMode,
  statsSummary,
  backgroundColor = '#070b14',
}: Props) {
  const [format, setFormat] = useState<ExportFormat>('pdf')
  const [title, setTitle] = useState(defaultTitle)
  const [subtitle, setSubtitle] = useState('')
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!open) return null

  const slug = (title.trim() || 'topologia-red')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

  const handleExport = async () => {
    const el = stageRef.current
    if (!el) return
    setExporting(true)
    setError(null)
    try {
      const filterNode = (node: HTMLElement) => {
        if (!node.classList) return true
        return !node.classList.contains('react-flow__controls') && !node.classList.contains('react-flow__attribution')
      }

      if (format === 'svg') {
        const svgUrl = await toSvg(el, {
          backgroundColor,
          filter: filterNode,
          cacheBust: true,
        })
        downloadDataUrl(svgUrl, `${slug}.svg`)
        onClose()
        return
      }

      const pngUrl = await toPng(el, {
        pixelRatio: 2,
        backgroundColor,
        filter: filterNode,
        cacheBust: true,
      })

      if (format === 'png') {
        downloadDataUrl(pngUrl, `${slug}.png`)
        onClose()
        return
      }

      // PDF horizontal corporativo para presentaciones
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
      const pageW = pdf.internal.pageSize.getWidth()
      const pageH = pdf.internal.pageSize.getHeight()

      // Fondo oscuro elegante en el encabezado
      pdf.setFillColor(10, 15, 28)
      pdf.rect(0, 0, pageW, 24, 'F')
      pdf.setTextColor(241, 245, 249)
      pdf.setFontSize(14)
      pdf.setFont('helvetica', 'bold')
      pdf.text(title.trim() || 'Mapa y Topología de Red', 12, 11)

      pdf.setFontSize(9)
      pdf.setFont('helvetica', 'normal')
      pdf.setTextColor(148, 163, 184)
      const metaLine = [companyName, subtitle.trim(), statsSummary].filter(Boolean).join('  ·  ')
      pdf.text(metaLine, 12, 18)

      const dateStr = new Date().toLocaleString()
      pdf.text(dateStr, pageW - 12, 11, { align: 'right' })

      // Imagen principal ajustada manteniendo proporción
      const rect = el.getBoundingClientRect()
      const aspect = rect.width / Math.max(1, rect.height)
      const availW = pageW - 16
      const availH = pageH - 34
      let drawW = availW
      let drawH = drawW / aspect
      if (drawH > availH) {
        drawH = availH
        drawW = drawH * aspect
      }
      const x = (pageW - drawW) / 2
      const y = 27 + (availH - drawH) / 2

      pdf.setFillColor(7, 11, 20)
      pdf.rect(8, 26, pageW - 16, pageH - 32, 'F')
      pdf.addImage(pngUrl, 'PNG', x, y, drawW, drawH, undefined, 'FAST')
      pdf.save(`${slug}.pdf`)
      onClose()
    } catch (err) {
      console.error('Export error:', err)
      setError('No se pudo generar la exportación. Si usas tiles satelitales externos, intenta con Oscuro NOC o Topología.')
    } finally {
      setExporting(false)
    }
  }

  const options: { id: ExportFormat; label: string; desc: string; icon: typeof FileText; note?: string }[] = [
    { id: 'pdf', label: 'PDF Presentación', desc: 'Documento horizontal listo para gerencia o clientes', icon: FileText },
    { id: 'png', label: 'Imagen PNG (2x)', desc: 'Captura nítida de alta resolución', icon: FileImage },
    {
      id: 'svg',
      label: 'Vector SVG',
      desc: 'Escalable sin pérdida de calidad',
      icon: FileCode2,
      note: viewMode === 'map' ? 'Recomendado en Topología' : undefined,
    },
  ]

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="glass-card w-full max-w-lg animate-fade-in overflow-hidden">
        <div className="flex items-center justify-between border-b border-border p-5">
          <div className="flex items-center gap-2">
            <Download className="h-5 w-5 text-brand-400" />
            <h2 className="text-base font-semibold text-foreground">Exportar Mapa / Topología</h2>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid gap-2">
            {options.map((opt) => {
              const Icon = opt.icon
              const active = format === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFormat(opt.id)}
                  className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border/60 bg-secondary/20 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-primary' : ''}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{opt.label}</span>
                      {opt.note && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">{opt.note}</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">{opt.desc}</p>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Título de la presentación / archivo</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-field py-1.5 text-xs"
                placeholder="Topología de Red ISP"
              />
            </div>
            {format === 'pdf' && (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Nota o subtítulo (opcional)</label>
                <input
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  className="input-field py-1.5 text-xs"
                  placeholder="Ej. Expansión Sector Norte — Q4"
                />
              </div>
            )}
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-secondary py-1.5 px-4 text-xs">
              Cancelar
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={handleExport}
              className="btn-primary py-1.5 px-4 text-xs"
            >
              {exporting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generando...
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" /> Descargar {format.toUpperCase()}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
