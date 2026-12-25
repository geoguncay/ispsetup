/**
 * Cliente tipado para Dispositivos → APs (/access-points/*).
 */
import api from '@/services/api'
import type { NodeRef } from '@/pages/maps/mapTypes'

export type LinkMode = 'ptmp' | 'ptp'
export type ApRole = 'ap' | 'station'
export type ApStatusType = 'online' | 'offline' | 'degraded' | 'unknown'
export type ApStatsRange = '1h' | '24h' | '7d' | '30d'
export type StationLinkStatus =
  | 'linked_here'
  | 'linked_other'
  | 'linkable'
  | 'no_match'
  | 'no_ip'
  | 'ambiguous'
export type StationIpSource = 'static_ip' | 'equipment' | 'detected'

export interface ApStationClientMatch {
  client_id: string
  full_name: string
  cedula: string
  active: boolean
  ip_source: StationIpSource
  current_ap_id: string | null
  current_ap_name: string | null
}

export interface ApStation {
  mac: string | null
  name: string | null
  ip: string | null
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  ccq_source: 'ap' | 'cpe' | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
  tx_capacity_mbps: number | null
  rx_capacity_mbps: number | null
  distance_m: number | null
  uptime_seconds: number | null
  link_status: StationLinkStatus
  matched_client: ApStationClientMatch | null
}

export interface ApStationBulkLinkResult {
  linked_count: number
  linked_client_ids: string[]
  skipped_count: number
  detail: AccessPointDeviceDetail
}

export interface ApProbePayload {
  ip: string
  snmp_community?: string | null
  snmp_port?: number | null
  ap_id?: string | null
}

export interface ApProbeResponse {
  reachable: boolean
  status: ApStatusType
  error: string | null
  snmp_version: string | null
  vendor: string | null
  model: string | null
  sys_name: string | null
  sys_descr: string | null
  firmware: string | null
  ssid: string | null
  mac_address: string | null
  frequency_mhz: number | null
  channel_width_mhz: number | null
  connected_stations: number | null
  signal_dbm: number | null
  web_https: boolean | null
  web_port: number | null
}

export interface ApMonitoringSummary {
  status: ApStatusType
  reachable: boolean
  vendor_detected: string | null
  sys_descr: string | null
  sys_name: string | null
  firmware: string | null
  uptime_seconds: number | null
  cpu_load: number | null
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
  airmax_quality: number | null
  airmax_capacity: number | null
  frequency_mhz: number | null
  channel_width_mhz: number | null
  ssid_detected: string | null
  mac_detected: string | null
  connected_stations: number | null
  tx_bps: number | null
  rx_bps: number | null
  error: string | null
  last_ok_at: string | null
  checked_at: string | null
}

export interface ApPeerSummary {
  id: string
  name: string
  role: ApRole
  ip: string | null
  status: ApStatusType
}

export interface ApLinkedClient {
  id: string
  full_name: string
  cedula: string
  active: boolean
  ip: string | null
  online: boolean | null
}

export interface AccessPointDevice {
  id: string
  name: string
  link_mode: LinkMode
  role: ApRole
  active: boolean
  site_id: string | null
  site_name: string | null
  router_id: string | null
  router_name: string | null
  ip: string | null
  vendor: string | null
  model: string | null
  ssid: string | null
  mac_address: string | null
  frequency_mhz: number | null
  channel_width_mhz: number | null
  latitude: number | null
  longitude: number | null
  rotation_deg: number
  beamwidth_deg: number | null
  coverage_radius_m: number | null
  web_port: number | null
  web_https: boolean
  snmp_enabled: boolean
  snmp_community_set: boolean
  snmp_port: number | null
  notes: string | null
  created_at: string
  updated_at: string
  status: ApStatusType
  monitoring: ApMonitoringSummary | null
  peer: ApPeerSummary | null
  connect_to: NodeRef | null
  linked_clients_count: number
}

export interface AccessPointDeviceDetail extends AccessPointDevice {
  stations: ApStation[]
  linked_clients: ApLinkedClient[]
  availability_24h_pct: number | null
  global_snmp_configured: boolean
  snmp_interval_minutes: number
}

export interface ApSnmpSample {
  timestamp: string
  reachable: boolean
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
  connected_stations: number | null
  tx_bps: number | null
  rx_bps: number | null
  cpu_load: number | null
}

export interface ApOutage {
  id: string
  started_at: string
  ended_at: string | null
  duration_seconds: number | null
  reason: string | null
}

export interface ApStatsSummary {
  availability_pct: number | null
  avg_signal_dbm: number | null
  min_signal_dbm: number | null
  avg_ccq: number | null
  max_stations: number | null
  avg_tx_bps: number | null
  avg_rx_bps: number | null
  outages_count: number
  total_downtime_seconds: number
}

export interface ApStatsResponse {
  range: ApStatsRange
  summary: ApStatsSummary
  samples: ApSnmpSample[]
  outages: ApOutage[]
}

export interface AccessPointCreatePayload {
  name: string
  link_mode?: LinkMode
  role?: ApRole
  site_id?: string | null
  router_id?: string | null
  ip?: string | null
  vendor?: string | null
  model?: string | null
  ssid?: string | null
  mac_address?: string | null
  frequency_mhz?: number | null
  channel_width_mhz?: number | null
  latitude?: number | null
  longitude?: number | null
  rotation_deg?: number
  beamwidth_deg?: number | null
  coverage_radius_m?: number | null
  web_port?: number | null
  web_https?: boolean
  snmp_enabled?: boolean
  snmp_community?: string | null
  snmp_port?: number | null
  notes?: string | null
  connect_to?: NodeRef | null
}

export type AccessPointUpdatePayload = Partial<AccessPointCreatePayload>

export interface PtpEndPayload {
  name: string
  ip?: string | null
  site_id?: string | null
  router_id?: string | null
  model?: string | null
  mac_address?: string | null
  latitude?: number | null
  longitude?: number | null
  web_port?: number | null
  web_https?: boolean
}

export interface PtpDeviceCreatePayload {
  ap: PtpEndPayload
  station: PtpEndPayload
  vendor?: string | null
  ssid?: string | null
  frequency_mhz?: number | null
  channel_width_mhz?: number | null
  snmp_enabled?: boolean
  snmp_community?: string | null
  snmp_port?: number | null
  notes?: string | null
  connect_to?: NodeRef | null
}

export const AP_VENDOR_OPTIONS = [
  { value: 'ubiquiti', label: 'Ubiquiti (airOS / airMAX)' },
  { value: 'mikrotik', label: 'MikroTik (RouterOS)' },
  { value: 'mimosa', label: 'Mimosa' },
  { value: 'cambium', label: 'Cambium' },
  { value: 'tplink', label: 'TP-Link' },
  { value: 'other', label: 'Otro' },
] as const

export const CHANNEL_WIDTH_OPTIONS = [5, 10, 20, 30, 40, 60, 80, 160] as const

export function apWebUrl(ap: Pick<AccessPointDevice, 'ip' | 'web_port' | 'web_https'>): string | null {
  if (!ap.ip) return null
  const proto = ap.web_https ? 'https' : 'http'
  const defaultPort = ap.web_https ? 443 : 80
  const portPart = ap.web_port && ap.web_port !== defaultPort ? `:${ap.web_port}` : ''
  return `${proto}://${ap.ip}${portPart}`
}

export function formatBps(bps: number | null | undefined): string {
  if (bps == null || Number.isNaN(bps)) return '—'
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(0)} kbps`
  return `${Math.round(bps)} bps`
}

export async function listAccessPoints(params?: {
  include_inactive?: boolean
  link_mode?: LinkMode
  site_id?: string
  router_id?: string
  search?: string
}): Promise<AccessPointDevice[]> {
  const { data } = await api.get('/access-points', { params })
  return data
}

export async function getAccessPoint(id: string): Promise<AccessPointDeviceDetail> {
  const { data } = await api.get(`/access-points/${id}`)
  return data
}

export async function createAccessPoint(payload: AccessPointCreatePayload): Promise<AccessPointDevice> {
  const { data } = await api.post('/access-points', payload)
  return data
}

export async function createPtpPair(payload: PtpDeviceCreatePayload): Promise<{ ap: AccessPointDevice; station: AccessPointDevice }> {
  const { data } = await api.post('/access-points/ptp', payload)
  return data
}

export async function updateAccessPoint(id: string, payload: AccessPointUpdatePayload): Promise<AccessPointDevice> {
  const { data } = await api.put(`/access-points/${id}`, payload)
  return data
}

/**
 * Actualiza un enlace PtP desde su extremo AP. Si el AP aún no tenía estación enlazada
 * (pasó de PtMP a PtP), el backend crea la estación y el enlace.
 */
export async function updatePtpPair(apId: string, payload: PtpDeviceCreatePayload): Promise<{ ap: AccessPointDevice; station: AccessPointDevice }> {
  const { data } = await api.put(`/access-points/ptp/${apId}`, payload)
  return data
}

export async function pollAccessPoint(id: string): Promise<AccessPointDeviceDetail> {
  const { data } = await api.post(`/access-points/${id}/poll`)
  return data
}

export async function probeAccessPoint(payload: ApProbePayload): Promise<ApProbeResponse> {
  const { data } = await api.post('/access-points/probe', payload)
  return data
}

export async function linkStationClient(
  apId: string,
  payload: { client_id: string; station_ip: string },
): Promise<AccessPointDeviceDetail> {
  const { data } = await api.post(`/access-points/${apId}/stations/link`, payload)
  return data
}

export async function linkAllMatchingStations(apId: string): Promise<ApStationBulkLinkResult> {
  const { data } = await api.post(`/access-points/${apId}/stations/link-all`)
  return data
}

export async function getAccessPointStats(id: string, range: ApStatsRange): Promise<ApStatsResponse> {
  const { data } = await api.get(`/access-points/${id}/stats`, { params: { range } })
  return data
}

export async function getAccessPointHistory(id: string) {
  const { data } = await api.get(`/access-points/${id}/history`)
  return data
}

export async function reactivateAccessPoint(id: string): Promise<AccessPointDevice> {
  const { data } = await api.post(`/access-points/${id}/reactivate`)
  return data
}

export async function deleteAccessPoint(
  id: string,
  options?: { delete_historical_data?: boolean; confirmation?: string },
): Promise<void> {
  await api.delete(`/access-points/${id}`, { params: options })
}
