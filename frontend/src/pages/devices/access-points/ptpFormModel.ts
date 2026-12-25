/**
 * Lógica pura del formulario de enlace PtP: parseo, par de extremos y valores iniciales.
 */
import type { AccessPointDevice } from '@/services/accessPoints'
import type { NodeRef } from '@/pages/maps/mapTypes'

export const parseNum = (v: string): number | null => {
  const t = v.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

export const parseIntOrNull = (v: string): number | null => {
  const t = v.trim()
  if (!t) return null
  const n = parseInt(t, 10)
  return Number.isFinite(n) ? n : null
}

export const parseRef = (v: string): NodeRef | null => {
  if (!v) return null
  const [type, id] = v.split(':')
  return { type: type as NodeRef['type'], id }
}

/** Extremos de un enlace PtP ya guardado. Un extremo es null si no se conoce el otro equipo. */
export interface PtpEditTarget {
  apId: string
  apEnd: AccessPointDevice | null
  stationEnd: AccessPointDevice | null
}

/** Dado uno de los equipos del enlace y el otro extremo (si se conoce), devuelve ambos extremos. */
export function ptpEditTarget(device: AccessPointDevice, partner: AccessPointDevice | null): PtpEditTarget {
  const isStation = device.role === 'station'
  const apEnd = isStation ? partner : device
  const stationEnd = isStation ? device : partner
  return {
    apId: apEnd?.id ?? '',
    apEnd,
    stationEnd,
  }
}

export interface PtpFormInitial {
  apName: string
  apIp: string
  apSiteId: string
  apRouterId: string
  apModel: string
  apMac: string
  apWebHttps: boolean
  apLat: string
  apLng: string
  stName: string
  stIp: string
  stSiteId: string
  stRouterId: string
  stModel: string
  stMac: string
  stWebHttps: boolean
  stLat: string
  stLng: string
  vendor: string
  ssid: string
  frequencyMhz: string
  channelWidthMhz: string
  connectTo: string
  snmpEnabled: boolean
  snmpCommunity: string
  snmpPort: string
  notes: string
}

const str = (v: number | null | undefined): string => (v == null ? '' : String(v))

/** Valores con los que arranca el formulario: vacíos al crear, los del enlace al editar. */
export function ptpFormInitial(edit: PtpEditTarget | null): PtpFormInitial {
  const a = edit?.apEnd
  const s = edit?.stationEnd
  const shared = a ?? s
  return {
    apName: a?.name ?? '',
    apIp: a?.ip ?? '',
    apSiteId: a?.site_id ?? '',
    apRouterId: a?.router_id ?? '',
    apModel: a?.model ?? '',
    apMac: a?.mac_address ?? '',
    apWebHttps: a?.web_https ?? true,
    apLat: str(a?.latitude),
    apLng: str(a?.longitude),
    stName: s?.name ?? '',
    stIp: s?.ip ?? '',
    stSiteId: s?.site_id ?? '',
    stRouterId: s?.router_id ?? '',
    stModel: s?.model ?? '',
    stMac: s?.mac_address ?? '',
    stWebHttps: s?.web_https ?? true,
    stLat: str(s?.latitude),
    stLng: str(s?.longitude),
    vendor: shared?.vendor ?? '',
    ssid: shared?.ssid ?? '',
    frequencyMhz: str(shared?.frequency_mhz),
    channelWidthMhz: str(shared?.channel_width_mhz),
    connectTo: a?.connect_to ? `${a.connect_to.type}:${a.connect_to.id}` : '',
    snmpEnabled: shared?.snmp_enabled ?? true,
    snmpCommunity: '',
    snmpPort: str(shared?.snmp_port),
    notes: shared?.notes ?? '',
  }
}
