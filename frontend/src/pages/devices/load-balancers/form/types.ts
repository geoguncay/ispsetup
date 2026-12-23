/**
 * Tipos compartidos del formulario de balanceador.
 */
import type { FieldErrors, UseFormRegister, UseFormSetValue, UseFormWatch } from 'react-hook-form'
import type { LanCandidate, NetworkFingerprint } from '@/pages/devices/shared/NetworkIdentityPanel'
import type { LbInterface, LoadBalancer } from '@/pages/devices/load-balancers/profile/types'
import type { LoadBalancerFormData } from './loadBalancerSchema'

export interface Site {
  id: string
  name: string
  latitude?: number | null
  longitude?: number | null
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
}

export interface LoadBalancerFormDialogProps {
  open: boolean
  onClose: () => void
  loadBalancer?: (Partial<LoadBalancer> & {
    id: string;
    name: string;
    ip: string;
    api_port: number;
    api_username: string;
    hw_model: string | null;
    notes: string | null;
    network_fingerprint?: NetworkFingerprint | null;
  }) | null
  initialTab?: 'info' | 'credentials' | 'topology'
  interfaces?: LbInterface[]
  onSuccess: (saved: { id: string }) => void
  onDelete?: (id: string) => void
}

/** Métodos de react-hook-form que usan las pestañas del formulario. */
export type LbFormApi = {
  register: UseFormRegister<LoadBalancerFormData>
  setValue: UseFormSetValue<LoadBalancerFormData>
  watch: UseFormWatch<LoadBalancerFormData>
  errors: FieldErrors<LoadBalancerFormData>
}
