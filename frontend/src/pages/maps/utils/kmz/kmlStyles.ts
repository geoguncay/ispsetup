/**
 * Estilos KML del documento: iconos, enlaces, sectores de cobertura y RF.
 */
import { LINK_KIND_COLOR, type LinkKind } from '../../types'
import { hexToKmlColor } from './kmzXml'
import { ICON_SPECS } from './kmzIcons'
export function buildIconStylesXml(usedStyleIds?: Set<string>): string {
  // Estilos KML para marcadores
  const iconStyles = ICON_SPECS.filter((spec) => !usedStyleIds || usedStyleIds.has(spec.styleId))
    .map(
      (spec) =>
        `  <Style id="${spec.styleId}">\n` +
        `    <IconStyle>\n` +
        `      <scale>${spec.scale}</scale>\n` +
        `      <Icon><href>${spec.filename}</href></Icon>\n` +
        `    </IconStyle>\n` +
        `    <LabelStyle><scale>${spec.kind === 'client' ? 0.72 : 0.88}</scale></LabelStyle>\n` +
        `  </Style>`,
    )
    .join('\n')
  return iconStyles
}

export function buildLinkStylesXml(): string {
  // Estilos KML para enlaces
  const linkWidths: Record<LinkKind, number> = {
    ptp: 3.2,
    uplink: 3.0,
    fiber: 2.6,
    ethernet: 2.4,
    ap: 1.5,
  }
  const linkStyles = (Object.keys(LINK_KIND_COLOR) as LinkKind[])
    .map(
      (kind) =>
        `  <Style id="link_${kind}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(LINK_KIND_COLOR[kind], kind === 'ap' ? 0.65 : 0.92)}</color>\n` +
        `      <width>${linkWidths[kind]}</width>\n` +
        `    </LineStyle>\n` +
        `  </Style>`,
    )
    .join('\n')
  return linkStyles
}

export function buildSectorStylesXml(): string {
  // Estilos KML para conos de cobertura RF
  const sectorColors: Record<'online' | 'degraded' | 'offline' | 'unknown', string> = {
    online: '#10b981',
    degraded: '#f59e0b',
    offline: '#ef4444',
    unknown: '#38bdf8',
  }
  const sectorStyles = (Object.entries(sectorColors) as [keyof typeof sectorColors, string][])
    .map(
      ([key, hex]) =>
        `  <Style id="sector_${key}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.8)}</color>\n` +
        `      <width>1.6</width>\n` +
        `    </LineStyle>\n` +
        `    <PolyStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.2)}</color>\n` +
        `    </PolyStyle>\n` +
        `  </Style>`,
    )
    .join('\n')
  return sectorStyles
}

export function buildRfStylesXml(): string {
  // Estilos KML para Línea de Vista 3D y 1.ª Zona de Fresnel 3D
  const rfStyleColors: Record<'clear' | 'partial' | 'blocked', string> = {
    clear: '#10b981',
    partial: '#f59e0b',
    blocked: '#ef4444',
  }
  const rfStyles = (Object.entries(rfStyleColors) as [keyof typeof rfStyleColors, string][])
    .map(
      ([statusKey, hex]) =>
        `  <Style id="los_${statusKey}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.96)}</color>\n` +
        `      <width>${statusKey === 'blocked' ? 3.5 : 3.0}</width>\n` +
        `    </LineStyle>\n` +
        `  </Style>\n` +
        `  <Style id="fresnel_${statusKey}">\n` +
        `    <LineStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.72)}</color>\n` +
        `      <width>1.2</width>\n` +
        `    </LineStyle>\n` +
        `    <PolyStyle>\n` +
        `      <color>${hexToKmlColor(hex, 0.24)}</color>\n` +
        `    </PolyStyle>\n` +
        `  </Style>`,
    )
    .join('\n') +
    `\n  <Style id="ground_profile">\n` +
    `    <LineStyle>\n` +
    `      <color>${hexToKmlColor('#38bdf8', 0.75)}</color>\n` +
    `      <width>2.0</width>\n` +
    `    </LineStyle>\n` +
    `  </Style>`
  return rfStyles
}

