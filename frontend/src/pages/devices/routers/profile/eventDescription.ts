import { formatDuration } from '@/pages/devices/shared/formatDuration'

type Detail = Record<string, unknown>

const SETTING_LABELS: Record<string, string> = {
  security_mode: 'Seguridad',
  traffic_accounting: 'Registro de tráfico',
  speed_control_type: 'Control de velocidad',
  resource_config: 'Recursos del router',
  speed_control: 'Control de velocidad',
  parent_queue: 'Cola padre',
  address_list: 'Lista de clientes',
  suspend_list: 'Lista de suspendidos',
  name: 'Nombre',
  ip: 'IP',
  api_port: 'Puerto API',
  api_username: 'Usuario API',
  password_api: 'Contraseña API',
  site_id: 'Sitio',
  notes: 'Notas',
  zerotier_node_id: 'Nodo ZeroTier',
  bandwidth_up: 'Ancho de banda de subida',
  bandwidth_down: 'Ancho de banda de bajada',
  default_wan_interface: 'Interfaz WAN por defecto',
  ping_target: 'Ping Target',
}

const REASON_LABELS: Record<string, string> = {
  offline: 'RouterOS no responde',
  tunnel_down: 'Túnel ZeroTier caído',
}

const labelFor = (key: string) => SETTING_LABELS[key] ?? key.replace(/_/g, ' ')

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : []
}

function truncate(text: string, max = 140): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Frases legibles del detalle de un evento de auditoría del router; vacío si no hay nada que añadir. */
export function describeEvent(action: string, detail: Detail | null): string[] {
  if (!detail) return []
  const lines: string[] = []
  const summary = typeof detail.summary === 'string' ? detail.summary : null

  switch (action) {
    case 'GATEWAY_OFFLINE': {
      const reason = typeof detail.reason === 'string' ? (REASON_LABELS[detail.reason] ?? detail.reason) : summary
      if (reason) lines.push(`Causa: ${reason}`)
      if (typeof detail.error === 'string') lines.push(`Error: ${truncate(detail.error)}`)
      if (detail.zerotier_online === true) lines.push('El túnel ZeroTier sigue activo')
      break
    }
    case 'GATEWAY_ONLINE': {
      if (typeof detail.downtime_seconds === 'number') {
        const previous = typeof detail.previous_reason === 'string' ? ` (${REASON_LABELS[detail.previous_reason] ?? detail.previous_reason})` : ''
        lines.push(`Estuvo caído ${formatDuration(detail.downtime_seconds)}${previous}`)
      }
      if (typeof detail.ros_version === 'string') lines.push(`RouterOS ${detail.ros_version}`)
      break
    }
    case 'UPDATE_GATEWAY': {
      const changed = [...stringList(detail.changed_settings), ...stringList(detail.fields_changed)]
      const unique = [...new Set(changed)]
      if (unique.length) lines.push(`Cambió: ${unique.map(labelFor).join(', ')}`)
      else lines.push('Ajustes aplicados sin cambios')
      const changes = detail.changes
      if (changes && typeof changes === 'object') {
        for (const [key, value] of Object.entries(changes as Record<string, { before?: unknown; after?: unknown }>)) {
          lines.push(`${labelFor(key)}: ${String(value?.before ?? '—')} → ${String(value?.after ?? '—')}`)
        }
      }
      break
    }
    case 'TEST_GATEWAY_CONNECTION': {
      lines.push(detail.success === false ? 'Prueba fallida' : 'Prueba exitosa')
      if (typeof detail.ip === 'string') lines.push(`${detail.ip}${detail.api_port ? `:${detail.api_port}` : ''}`)
      if (typeof detail.ros_version === 'string') lines.push(`RouterOS ${detail.ros_version}`)
      if (typeof detail.error === 'string') lines.push(`Error: ${truncate(detail.error)}`)
      break
    }
    case 'ROUTER_CLIENT_SYNC': {
      if (typeof detail.synced_count === 'number' && typeof detail.total === 'number') {
        lines.push(`${detail.synced_count} de ${detail.total} clientes sincronizados`)
      }
      if (typeof detail.pending_count === 'number' && detail.pending_count > 0) {
        lines.push(`${detail.pending_count} pendientes de reintento`)
      }
      break
    }
    default: {
      if (summary) lines.push(summary)
      if (typeof detail.reason === 'string') lines.push(`Motivo: ${detail.reason}`)
      if (typeof detail.plan_name === 'string') lines.push(`Plan: ${detail.plan_name}`)
      if (typeof detail.imported_count === 'number') lines.push(`${detail.imported_count} importados`)
      if (typeof detail.disabled === 'boolean') lines.push(detail.disabled ? 'Deshabilitada' : 'Habilitada')
      if (typeof detail.ip === 'string') lines.push(`IP: ${detail.ip}`)
    }
  }
  return lines
}
