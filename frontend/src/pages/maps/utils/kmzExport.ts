/**
 * Exportación geográfica a KMZ (KML 2.2 + iconos PNG en paquete ZIP estándar).
 * Fachada: la lógica vive en utils/kmz/ y se reexporta aquí para los consumidores existentes.
 */
import { analyzeLinksTerrain, renderTerrainProfilePng } from './kmzRfProfile'
import type { KmzExportInput } from './kmz/kmzTypes'
import { ICON_SPECS, renderIconPng } from './kmz/kmzIcons'
import { collectRfLinkJobs } from './kmz/kmzRfJobs'
import { buildKmlDocument } from './kmz/kmlDocument'
import { buildZipBlob } from './kmz/kmzZip'

/** Genera el Blob `.kmz` (ZIP con `doc.kml`, iconos PNG y gráficas de perfil de terreno embebidas). */
export async function generateKmzBlob(input: KmzExportInput): Promise<Blob> {
  let rfAnalyses = input.rfAnalyses
  const embeddedProfiles = new Set<string>(input.embeddedProfiles ?? [])
  const profileEntries: { name: string; data: Uint8Array }[] = []

  if (!rfAnalyses && input.options.includeLinks && input.options.includeTerrainLos) {
    const jobs = collectRfLinkJobs(input.filtered, input.options)
    if (jobs.length > 0) {
      input.onProgress?.(`Consultando relieve de ${jobs.length} enlace(s)...`)
      rfAnalyses = await analyzeLinksTerrain(jobs, input.elevationFetcher, (done, total) => {
        input.onProgress?.(`Analizando terreno y LoS (${done}/${total})...`)
      })
    }
  }

  if (rfAnalyses && rfAnalyses.size > 0) {
    input.onProgress?.(`Renderizando ${rfAnalyses.size} gráfica(s) de perfil RF...`)
    for (const analysis of rfAnalyses.values()) {
      const png = await renderTerrainProfilePng(analysis)
      if (png) {
        embeddedProfiles.add(analysis.profilePngFilename)
        profileEntries.push({ name: analysis.profilePngFilename, data: png })
      }
    }
  }

  input.onProgress?.('Empaquetando archivo KMZ...')
  const usedStyleIds = new Set<string>()
  const kmlText = buildKmlDocument({ ...input, rfAnalyses, embeddedProfiles }, usedStyleIds)
  const entries: { name: string; data: Uint8Array }[] = [
    { name: 'doc.kml', data: new TextEncoder().encode(kmlText) },
    ...profileEntries,
  ]

  const neededIcons = ICON_SPECS.filter((spec) => usedStyleIds.has(spec.styleId))
  const rendered = await Promise.all(
    neededIcons.map(async (spec) => ({
      name: spec.filename,
      data: await renderIconPng(spec),
    })),
  )
  for (const icon of rendered) {
    if (icon.data) {
      entries.push({ name: icon.name, data: icon.data })
    }
  }

  return buildZipBlob(entries, 'application/vnd.google-earth.kmz')
}

export type { TerrainLosScope, KmzExportOptions, KmzExportInput, KmzExportCounts } from './kmz/kmzTypes'
export { escapeXml, hexToKmlColor } from './kmz/kmzXml'
export { countKmzExportable } from './kmz/kmzCount'
export { buildKmlDocument } from './kmz/kmlDocument'
export { buildZipBlob } from './kmz/kmzZip'
