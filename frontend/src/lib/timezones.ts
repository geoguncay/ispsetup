/**
 * Utilidades de zonas horarias IANA compartidas entre SetupPage y Ajustes del Sistema.
 */

const FALLBACK_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Santo_Domingo',
  'America/Guayaquil',
  'America/Bogota',
  'America/Mexico_City',
  'America/Lima',
  'America/Santiago',
  'America/Buenos_Aires',
  'Europe/Madrid',
  'Europe/London',
]

// Un representante conocido por desfase horario, para no listar las ~400 zonas IANA.
const PREFERRED_ZONES = [
  'Pacific/Midway',
  'Pacific/Honolulu',
  'America/Anchorage',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/Mexico_City',
  'America/Guatemala',
  'America/Costa_Rica',
  'America/Guayaquil',
  'America/Bogota',
  'America/Lima',
  'America/New_York',
  'America/Santo_Domingo',
  'America/Caracas',
  'America/La_Paz',
  'America/Santiago',
  'America/Buenos_Aires',
  'America/Sao_Paulo',
  'Atlantic/South_Georgia',
  'Atlantic/Azores',
  'UTC',
  'Europe/London',
  'Europe/Madrid',
  'Europe/Berlin',
  'Europe/Athens',
  'Europe/Moscow',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Kolkata',
  'Asia/Dhaka',
  'Asia/Bangkok',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Noumea',
  'Pacific/Auckland',
  'Pacific/Tongatapu',
]

export function getUtcOffsetLabel(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date())
    const offset = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
    return offset.replace('GMT', 'UTC')
  } catch {
    return 'UTC'
  }
}

function offsetToMinutes(offsetLabel: string): number {
  const match = offsetLabel.match(/UTC([+-]\d{1,2})(?::(\d{2}))?/)
  if (!match) return 0
  const sign = match[1].startsWith('-') ? -1 : 1
  const hours = Math.abs(parseInt(match[1], 10))
  const minutes = match[2] ? parseInt(match[2], 10) : 0
  return sign * (hours * 60 + minutes)
}

export interface TimezoneOption {
  value: string
  label: string
}

export const TIMEZONE_OPTIONS: TimezoneOption[] = (() => {
  let names: string[]
  try {
    // @ts-expect-error - supportedValuesOf no está en el lib target del proyecto pero sí en los navegadores soportados
    const list = Intl.supportedValuesOf?.('timeZone') as string[] | undefined
    names = list && list.length ? list : FALLBACK_TIMEZONES
  } catch {
    names = FALLBACK_TIMEZONES
  }

  const zonesByOffset = new Map<string, string[]>()
  for (const tz of names) {
    const offset = getUtcOffsetLabel(tz)
    const bucket = zonesByOffset.get(offset)
    if (bucket) bucket.push(tz)
    else zonesByOffset.set(offset, [tz])
  }

  const options = Array.from(zonesByOffset.entries()).map(([offset, zones]) => {
    const representative = zones.find((tz) => PREFERRED_ZONES.includes(tz)) ?? [...zones].sort()[0]
    return { value: representative, label: `${offset} ${representative}` }
  })

  return options.sort((a, b) => offsetToMinutes(a.label) - offsetToMinutes(b.label))
})()

export function formatTimezoneOption(tz: string): TimezoneOption {
  return { value: tz, label: `${getUtcOffsetLabel(tz)} ${tz}` }
}

export function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return tz && tz.length > 0 ? tz : 'UTC'
  } catch {
    return 'UTC'
  }
}
