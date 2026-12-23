/**
 * Helpers compartidos del panel de perfil RF.
 */
import { type NodeType } from '../../types'
export const SAMPLES = 48
export function profileUrlFor(type: NodeType, id: string): string {
  switch (type) {
    case 'load_balancer':
      return `/load-balancers/${id}`
    case 'router':
      return `/routers/${id}`
    case 'ap':
      return `/access-points/${id}`
    case 'client':
      return `/clients/${id}`
  }
}

export function cardinalAzimuth(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']
  const idx = Math.round((deg % 360) / 45) % 8
  return `${Math.round(deg)}°${dirs[idx]}`
}
