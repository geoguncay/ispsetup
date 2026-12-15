/**
 * ExportModal — Exporta el Mapa Geográfico, Lienzo de Topología o Vista Dividida a PNG, SVG, PDF corporativo o KMZ (Google Earth / QGIS).
 */
import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { toPng, toSvg } from 'html-to-image'
import { jsPDF } from 'jspdf'
import { Download, FileCode2, FileImage, FileText, Globe, Loader2, X } from 'lucide-react'
import type { SnapshotSite, ViewMode } from '../types'
import type { FilteredTopology } from '../utils/filterSnapshot'
import { countKmzExportable, generateKmzBlob, type KmzExportOptions } from '../utils/kmzExport'

interface Props {
  open: boolean
  onClose: () => void
  stageRef: React.RefObject<HTMLDivElement | null>
  companyName: string
  defaultTitle: string
  viewMode: ViewMode
  statsSummary: string
  backgroundColor?: string
  filtered: FilteredTopology
  sites: SnapshotSite[]
  defaultIncludeSectors?: boolean
}

type ExportFormat = 'pdf' | 'png' | 'svg' | 'kmz'

function downloadDataUrl(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  try {
    downloadDataUrl(url, filename)
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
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
  filtered,
  sites,
  defaultIncludeSectors = false,
}: Props) {
  const [format, setFormat] = useState<ExportFormat>('pdf')
  const [title, setTitle] = useState(defaultTitle)
  const [subtitle, setSubtitle] = useState('')
  const hasPtpLinks = filtered.links.some((l) => l.kind === 'ptp')
  const [kmzOptions, setKmzOptions] = useState<KmzExportOptions>({
    includeSectors: defaultIncludeSectors || filtered.accessPoints.some((ap) => !filtered.ptpApIds.has(ap.id)),
    includeLinks: true,
    includeClients: true,
    includeSites: true,
    include3dTowers: true,
    includeTerrainLos: true,
    includeFresnel3d: true,
    terrainLosScope: hasPtpLinks ? 'ptp' : 'all_rf',
    defaultApHeightM: 12,
    defaultClientHeightM: 6,
  })
  const [exporting, setExporting] = useState(false)
  const [progressText, setProgressText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const kmzCounts = useMemo(
    () => countKmzExportable(filtered, sites, kmzOptions),
    [filtered, sites, kmzOptions],
  )

  if (!open) return null

  const slug = (title.trim() || 'topologia-red')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

  const kmzSummaryParts = [
    kmzCounts.sites > 0 ? `${kmzCounts.sites} sitios` : null,
    kmzCounts.loadBalancers > 0 ? `${kmzCounts.loadBalancers} balanceadores` : null,
    kmzCounts.routers > 0 ? `${kmzCounts.routers} routers` : null,
    kmzCounts.aps > 0 ? `${kmzCounts.aps} APs` : null,
    kmzCounts.ptpAps > 0 ? `${kmzCounts.ptpAps} PtP` : null,
    kmzCounts.sectors > 0 ? `${kmzCounts.sectors} sectores RF` : null,
    kmzCounts.clients > 0 ? `${kmzCounts.clients} clientes` : null,
    kmzCounts.links > 0
      ? `${kmzCounts.links} enlaces${kmzCounts.rfAnalyzedLinks > 0 ? ` (${kmzCounts.rfAnalyzedLinks} con LoS 3D/perfil)` : ''}`
      : null,
  ].filter(Boolean)

  const handleExport = async () => {
    setExporting(true)
    setProgressText(null)
    setError(null)
    try {
      if (format === 'kmz') {
        if (kmzCounts.totalPlacemarks === 0) {
          setError('No hay elementos visibles con coordenadas geográficas para exportar a KMZ.')
          return
        }
        const blob = await generateKmzBlob({
          title: title.trim() || defaultTitle,
          subtitle: subtitle.trim() || undefined,
          companyName,
          statsSummary,
          filtered,
          sites,
          options: kmzOptions,
          onProgress: (stage) => setProgressText(stage),
        })
        downloadBlob(blob, `${slug}.kmz`)
        onClose()
        return
      }

      const el = stageRef.current
      if (!el) return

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
      setError(
        format === 'kmz'
          ? 'No se pudo generar el archivo KMZ. Intenta nuevamente.'
          : 'No se pudo generar la exportación. Si usas tiles satelitales externos, intenta con Mapa de Calles o Topología.',
      )
    } finally {
      setExporting(false)
      setProgressText(null)
    }
  }

  const options: { id: ExportFormat; label: string; desc: string; icon: typeof FileText; note?: string }[] = [
    {
      id: 'kmz',
      label: 'Google Earth (KMZ)',
      desc: 'Torres 3D, Línea de Vista, 1ª Zona Fresnel, perfil de terreno e iconos embebidos',
      icon: Globe,
      note: viewMode === 'topology' ? 'Solo equipos con GPS' : undefined,
    },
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

  const disableDownload = exporting || (format === 'kmz' && kmzCounts.totalPlacemarks === 0)

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="glass-card w-full max-w-lg max-h-[90vh] flex flex-col animate-fade-in overflow-hidden">
        <div className="flex items-center justify-between border-b border-border p-5 shrink-0">
          <div className="flex items-center gap-2">
            <Download className="h-5 w-5 text-brand-400" />
            <h2 className="text-base font-semibold text-foreground">Exportar Mapa / Topología</h2>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="grid gap-2">
            {options.map((opt) => {
              const Icon = opt.icon
              const active = format === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setFormat(opt.id)
                    setError(null)
                  }}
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

          {format === 'kmz' && (
            <div className="rounded-xl border border-border/60 bg-secondary/25 p-3 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Contenido del archivo KMZ (respeta filtros y capas activas)
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={kmzOptions.includeSectors}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeSectors: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Conos de cobertura RF</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={kmzOptions.includeLinks}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeLinks: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Enlaces (PtP / Red)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={kmzOptions.includeClients}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeClients: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Clientes</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={kmzOptions.includeSites}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeSites: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Sitios / Torres</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={kmzOptions.include3dTowers}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, include3dTowers: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Alturas 3D de APs</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    disabled={!kmzOptions.includeLinks}
                    checked={kmzOptions.includeLinks && kmzOptions.includeTerrainLos}
                    onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeTerrainLos: e.target.checked }))}
                    className="rounded border-border accent-primary"
                  />
                  <span>Perfil terreno y LoS 3D</span>
                </label>
              </div>

              {kmzOptions.includeLinks && kmzOptions.includeTerrainLos && (
                <div className="space-y-2 border-t border-border/50 pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer text-foreground">
                      <input
                        type="checkbox"
                        checked={kmzOptions.includeFresnel3d}
                        onChange={(e) => setKmzOptions((prev) => ({ ...prev, includeFresnel3d: e.target.checked }))}
                        className="rounded border-border accent-primary"
                      />
                      <span>1ª Zona de Fresnel 3D</span>
                    </label>
                    <select
                      value={kmzOptions.terrainLosScope}
                      onChange={(e) =>
                        setKmzOptions((prev) => ({
                          ...prev,
                          terrainLosScope: e.target.value as 'ptp' | 'all_rf',
                        }))
                      }
                      className="rounded-md border border-border/60 bg-background/70 px-2 py-1 text-[11px] text-foreground focus:outline-none"
                    >
                      <option value="ptp">Solo enlaces PtP</option>
                      <option value="all_rf">Todos los enlaces RF (PtP + Clientes)</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] text-muted-foreground">
                    <label className="flex items-center justify-between gap-1.5 rounded-lg bg-background/40 px-2 py-1">
                      <span>Altura AP defecto</span>
                      <span className="flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={300}
                          value={kmzOptions.defaultApHeightM}
                          onChange={(e) =>
                            setKmzOptions((prev) => ({
                              ...prev,
                              defaultApHeightM: Math.max(1, Math.min(300, Number(e.target.value) || 12)),
                            }))
                          }
                          className="w-12 rounded border border-border/60 bg-background px-1 py-0.5 text-right font-mono text-[11px] text-foreground"
                        />
                        m
                      </span>
                    </label>
                    <label className="flex items-center justify-between gap-1.5 rounded-lg bg-background/40 px-2 py-1">
                      <span>Altura CPE cliente</span>
                      <span className="flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={kmzOptions.defaultClientHeightM}
                          onChange={(e) =>
                            setKmzOptions((prev) => ({
                              ...prev,
                              defaultClientHeightM: Math.max(1, Math.min(100, Number(e.target.value) || 6)),
                            }))
                          }
                          className="w-12 rounded border border-border/60 bg-background px-1 py-0.5 text-right font-mono text-[11px] text-foreground"
                        />
                        m
                      </span>
                    </label>
                  </div>
                </div>
              )}
              <div className="rounded-lg bg-background/50 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                {kmzCounts.totalPlacemarks > 0 ? (
                  <>
                    <span className="font-medium text-foreground">Se exportarán:</span> {kmzSummaryParts.join(' · ')}
                    {kmzCounts.skippedWithoutCoords > 0 && (
                      <span className="block text-amber-400/90 mt-0.5">
                        {kmzCounts.skippedWithoutCoords} elemento(s) omitido(s) por no tener coordenadas GPS.
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-amber-400">
                    No hay elementos visibles con coordenadas GPS para exportar.
                  </span>
                )}
              </div>
            </div>
          )}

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
            {(format === 'pdf' || format === 'kmz') && (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  {format === 'kmz' ? 'Descripción del documento KMZ (opcional)' : 'Nota o subtítulo (opcional)'}
                </label>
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
              disabled={disableDownload}
              onClick={handleExport}
              className="btn-primary py-1.5 px-4 text-xs disabled:opacity-50"
            >
              {exporting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {progressText || 'Generando...'}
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
