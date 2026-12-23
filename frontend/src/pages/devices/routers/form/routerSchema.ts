/**
 * Esquema de validación del formulario de router.
 */
import { z } from 'zod'

export const routerSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  ip: z.string().min(7, 'IP inválida').max(45),
  api_port: z.coerce.number().min(1).max(65535),
  api_username: z.string().min(1, 'Requerido').max(120),
  password_api: z.string().optional(),
  api_timeout: z.coerce.number().int().min(1).max(120),
  api_attempts: z.coerce.number().int().min(1).max(10),
  api_ssl: z.boolean(),
  api_debug: z.boolean(),
  hw_model: z.string().max(120).optional(),
  notes: z.string().optional(),
  latitude: z.coerce.number().optional().nullable(),
  longitude: z.coerce.number().optional().nullable(),
  traffic_monitoring: z.boolean().default(true),
  speed_control: z.boolean().default(true),
  sync_logs: z.boolean().default(true),
  alert_notifications: z.boolean().default(true),
  site_id: z.string().optional().nullable(),
  zerotier_node_id: z.string().optional().nullable(),
  access_type: z.enum(['direct', 'zerotier', 'wireguard', 'vpn']).optional().nullable(),
  lan_ip: z.string().max(45).optional().nullable(),
  default_wan_interface: z.string().max(64).optional().nullable(),
  ping_target: z.string().max(64).optional().nullable(),
}).refine(
  (data) => {
    if (!data.id && (!data.password_api || data.password_api.trim() === '')) {
      return false
    }
    return true
  },
  {
    message: 'Requerido',
    path: ['password_api'],
  }
)

export type RouterFormData = z.infer<typeof routerSchema>
