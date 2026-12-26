/**
 * Cliente tipado para Clientes → equipos (/clients/equipment/*).
 */
import api from '@/services/api'
import type { EquipmentProbeResponse } from '@/types/api'

export type EquipmentProbeResult = EquipmentProbeResponse

/** Lee un equipo por SNMP (con la community guardada) para rellenar el formulario del cliente. */
export async function probeClientEquipment(ip: string): Promise<EquipmentProbeResult> {
  const { data } = await api.post('/clients/equipment/probe', { ip })
  return data
}
