/**
 * Tipos compartidos del formulario de router.
 */
import type { FieldErrors, UseFormRegister, UseFormSetValue, UseFormWatch } from 'react-hook-form'
import type { LanCandidate, NetworkFingerprint } from '@/pages/devices/shared/NetworkIdentityPanel'
import type { InterfaceRates } from '@/pages/devices/routers/profile/topologyTypes'
import type { RouterFormData } from './routerSchema'

export interface Site {
  id: string
  name: string
  latitude?: number | null
  longitude?: number | null
}

/** Interfaz del router tal como la reporta ISPSETUP; speed_mbps = velocidad de enlace (solo puertos ethernet). */
export interface DetectedInterface {
  name: string
  type?: string | null
  running?: boolean
  speed_mbps?: number | null
}

export interface TestResult {
  success: boolean
  message: string
  ros_version?: string
  uptime?: string
  error?: string
  ros_identity?: string | null
  management_interface?: string | null
  detected_access_type?: string | null
  lan_candidates?: LanCandidate[]
  interfaces?: DetectedInterface[]
}

export interface RouterFormDialogProps {
  open: boolean
  onClose: () => void
  router?: {
    id: string;
    name: string;
    ip: string;
    api_port: number;
    api_username: string;
    api_timeout?: number;
    api_attempts?: number;
    api_ssl?: boolean;
    api_debug?: boolean;
    hw_model: string | null;
    notes: string | null;
    status?: 'online' | 'offline' | 'tunnel_down' | 'degraded' | 'unknown' | null;
    latitude?: number | null;
    longitude?: number | null;
    traffic_monitoring?: boolean;
    speed_control?: boolean;
    sync_logs?: boolean;
    alert_notifications?: boolean;
    site_id?: string | null;
    site_name?: string | null;
    zerotier_node_id?: string | null;
    access_type?: string | null;
    lan_ip?: string | null;
    effective_lan_ip?: string | null;
    effective_access_type?: string | null;
    network_fingerprint?: NetworkFingerprint | null;
    ros_version?: string | null;
    uptime?: string | null;
    default_wan_interface?: string | null;
    ping_target?: string | null;
    bandwidth_down?: number | null;
    bandwidth_up?: number | null;
    alert_config?: { internet_check_targets?: string[] } | null;
  } | null
  initialTab?: 'device' | 'credentials' | 'topology'
  interfaceRates?: InterfaceRates
  onSuccess: (savedRouter: { id: string }) => void
  onDelete?: (id: string) => void
}

/** Métodos de react-hook-form que usan las pestañas del formulario. */
export type RouterFormApi = {
  register: UseFormRegister<RouterFormData>
  setValue: UseFormSetValue<RouterFormData>
  watch: UseFormWatch<RouterFormData>
  errors: FieldErrors<RouterFormData>
}
