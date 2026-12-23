/**
 * Utilidades XML y de descripción para KML (escapes, colores, coordenadas).
 */

export function hasValidCoords(lat: number | null | undefined, lng: number | null | undefined): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  )
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function escapeCdata(value: string): string {
  return value.replace(/]]>/g, ']]]]><![CDATA[>')
}

/** Convierte `#rrggbb` + alpha [0..1] al formato KML `aabbggrr`. */
export function hexToKmlColor(hex: string, alpha = 1): string {
  const clean = hex.replace('#', '').trim()
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6)
  const r = expanded.slice(0, 2)
  const g = expanded.slice(2, 4)
  const b = expanded.slice(4, 6)
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0')
  return `${a}${b}${g}${r}`.toLowerCase()
}

export function buildDescriptionHtml(badgeText: string, badgeColor: string, rows: [string, string | null | undefined][]): string {
  const validRows = rows.filter(([, val]) => val != null && String(val).trim() !== '')
  const trs = validRows
    .map(
      ([label, val]) =>
        `<tr><td style="padding:2px 8px 2px 0;color:#64748b;font-weight:600;white-space:nowrap;">${escapeXml(label)}</td><td style="padding:2px 0;color:#0f172a;">${escapeXml(String(val))}</td></tr>`,
    )
    .join('')
  return (
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;min-width:210px;">` +
    `<div style="margin-bottom:6px;"><span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${escapeXml(badgeColor)};color:#ffffff;font-weight:700;font-size:11px;">${escapeXml(badgeText)}</span></div>` +
    `<table style="border-collapse:collapse;">${trs}</table>` +
    `</div>`
  )
}

export function buildExtendedData(fields: Record<string, string | number | boolean | null | undefined>): string {
  const items = Object.entries(fields)
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(
      ([k, v]) =>
        `      <Data name="${escapeXml(k)}"><value>${escapeXml(String(v))}</value></Data>`,
    )
  if (items.length === 0) return ''
  return `    <ExtendedData>\n${items.join('\n')}\n    </ExtendedData>\n`
}

export function coordStr(lat: number, lng: number, altMeters = 0): string {
  const alt = Number.isFinite(altMeters) ? Math.round(altMeters * 10) / 10 : 0
  return `${lng.toFixed(6)},${lat.toFixed(6)},${alt}`
}
