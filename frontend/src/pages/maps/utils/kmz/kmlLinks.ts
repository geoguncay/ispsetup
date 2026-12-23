/**
 * Carpetas KML de enlaces: línea de vista 3D, zona de Fresnel y trazas de terreno.
 */
import { formatDistance, haversineMeters, LINK_KIND_COLOR, LINK_KIND_LABEL, makeNodeKey, type SnapshotLink } from '../../types'
import { rfStatusColor, rfStatusLabel } from '../kmzRfProfile'
import type { KmzExportInput } from './kmzTypes'
import { escapeXml, escapeCdata, buildDescriptionHtml, buildExtendedData, coordStr } from './kmzXml'
export function addLinkFolders(folders: string[], filtered: KmzExportInput['filtered'], nodeGeo: Map<string, { lat: number; lng: number; name: string }>, rfAnalyses: KmzExportInput['rfAnalyses'], embeddedProfiles: KmzExportInput['embeddedProfiles'], options: KmzExportInput['options']): void {
  // 8. Enlaces (con Línea de Vista 3D, Perfil de Terreno embebido y 1.ª Zona de Fresnel 3D)
  if (options.includeLinks && filtered.links.length > 0) {
    const linkPlacemarks: string[] = []
    const fresnelPlacemarks: string[] = []
    const groundProfilePlacemarks: string[] = []

    for (const l of filtered.links as SnapshotLink[]) {
      const src = nodeGeo.get(makeNodeKey(l.source_type, l.source_id))
      const dst = nodeGeo.get(makeNodeKey(l.target_type, l.target_id))
      if (!src || !dst) continue
      const dist = haversineMeters([src.lat, src.lng], [dst.lat, dst.lng])
      const linkName = l.label?.trim() || `${src.name} → ${dst.name}`
      const rf = rfAnalyses?.get(l.id)

      if (rf) {
        const badgeColor = rfStatusColor(rf.status)
        const baseDesc = buildDescriptionHtml(
          `${LINK_KIND_LABEL[l.kind] || l.kind} · ${rfStatusLabel(rf.status)}`,
          badgeColor,
          [
            ['Origen (altura)', `${rf.sourceName} (${rf.sourceHeightM} m AGL · ${Math.round(rf.samples[0].groundElevM)} msnm)`],
            ['Destino (altura)', `${rf.targetName} (${rf.targetHeightM} m AGL · ${Math.round(rf.samples[rf.samples.length - 1].groundElevM)} msnm)`],
            ['Distancia', formatDistance(rf.distanceM)],
            ['Frecuencia', `${rf.freqMhz} MHz`],
            ['Despeje mínimo', `${rf.minClearanceM >= 0 ? '+' : ''}${rf.minClearanceM} m (${rf.minClearancePct}% 1ª Fresnel)`],
            ['Etiqueta', l.label],
          ],
        )
        const hasChartImg = Boolean(embeddedProfiles?.has(rf.profilePngFilename))
        const desc = hasChartImg
          ? `${baseDesc}<div style="margin-top:8px;"><img src="${escapeXml(rf.profilePngFilename)}" width="520" style="border-radius:6px;display:block;" alt="Perfil de terreno y Zona de Fresnel"/></div>`
          : baseDesc

        const ext = buildExtendedData({
          type: 'link',
          id: l.id,
          kind: l.kind,
          source_name: rf.sourceName,
          target_name: rf.targetName,
          source_height_m: rf.sourceHeightM,
          target_height_m: rf.targetHeightM,
          distance_m: Math.round(rf.distanceM),
          frequency_mhz: rf.freqMhz,
          los_status: rf.status,
          min_clearance_m: rf.minClearanceM,
          min_fresnel_pct: rf.minClearancePct,
        })

        // Línea de Vista 3D en altitud absoluta MSL (compensando curvatura terrestre)
        const losCoords = rf.samples.map((s) => coordStr(s.lat, s.lng, s.losMsl3dM)).join(' ')
        linkPlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(linkName)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#los_${rf.status}</styleUrl>\n` +
            ext +
            `      <LineString>\n` +
            `        <altitudeMode>absolute</altitudeMode>\n` +
            `        <coordinates>${losCoords}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )

        // Traza pegada al terreno para usar "Mostrar perfil de elevación" nativo en Google Earth Pro
        const groundCoords = rf.samples.map((s) => coordStr(s.lat, s.lng, 0)).join(' ')
        groundProfilePlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(`Terreno: ${linkName}`)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#ground_profile</styleUrl>\n` +
            `      <LineString>\n` +
            `        <tessellate>1</tessellate>\n` +
            `        <altitudeMode>clampToGround</altitudeMode>\n` +
            `        <coordinates>${groundCoords}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )

        // Envolvente vertical 3D de la 1.ª Zona de Fresnel
        if (options.includeFresnel3d && rf.samples.length >= 3) {
          const upper = rf.samples.map((s) => coordStr(s.lat, s.lng, s.fresnelHigh3dM))
          const lower = [...rf.samples].reverse().map((s) => coordStr(s.lat, s.lng, s.fresnelLow3dM))
          const ringCoords = [...upper, ...lower, upper[0]].join(' ')
          fresnelPlacemarks.push(
            `    <Placemark>\n` +
              `      <name>${escapeXml(`1ª Zona Fresnel: ${linkName}`)}</name>\n` +
              `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
              `      <styleUrl>#fresnel_${rf.status}</styleUrl>\n` +
              `      <Polygon>\n` +
              `        <altitudeMode>absolute</altitudeMode>\n` +
              `        <outerBoundaryIs><LinearRing><coordinates>${ringCoords}</coordinates></LinearRing></outerBoundaryIs>\n` +
              `      </Polygon>\n` +
              `    </Placemark>`,
          )
        }
      } else {
        const color = LINK_KIND_COLOR[l.kind] || '#38bdf8'
        const desc = buildDescriptionHtml(LINK_KIND_LABEL[l.kind] || l.kind, color, [
          ['Origen', src.name],
          ['Destino', dst.name],
          ['Distancia', formatDistance(dist)],
          ['Etiqueta', l.label],
        ])
        const ext = buildExtendedData({
          type: 'link',
          id: l.id,
          kind: l.kind,
          source_name: src.name,
          target_name: dst.name,
          distance_m: Math.round(dist),
        })
        linkPlacemarks.push(
          `    <Placemark>\n` +
            `      <name>${escapeXml(linkName)}</name>\n` +
            `      <description><![CDATA[${escapeCdata(desc)}]]></description>\n` +
            `      <styleUrl>#link_${l.kind}</styleUrl>\n` +
            ext +
            `      <LineString>\n` +
            `        <tessellate>1</tessellate>\n` +
            `        <coordinates>${coordStr(src.lat, src.lng)} ${coordStr(dst.lat, dst.lng)}</coordinates>\n` +
            `      </LineString>\n` +
            `    </Placemark>`,
        )
      }
    }

    if (linkPlacemarks.length > 0) {
      const folderTitle = rfAnalyses && rfAnalyses.size > 0
        ? `Enlaces y Línea de Vista 3D (${linkPlacemarks.length})`
        : `Enlaces (${linkPlacemarks.length})`
      folders.push(`  <Folder>\n    <name>${folderTitle}</name>\n${linkPlacemarks.join('\n')}\n  </Folder>`)
    }
    if (fresnelPlacemarks.length > 0) {
      folders.push(`  <Folder>\n    <name>1ª Zona de Fresnel 3D (${fresnelPlacemarks.length})</name>\n${fresnelPlacemarks.join('\n')}\n  </Folder>`)
    }
    if (groundProfilePlacemarks.length > 0) {
      folders.push(
        `  <Folder>\n    <name>Trazas de terreno (Perfil Google Earth) (${groundProfilePlacemarks.length})</name>\n    <visibility>0</visibility>\n${groundProfilePlacemarks.join('\n')}\n  </Folder>`,
      )
    }
  }
}

