/**
 * Iconos de marcadores para KMZ: especificaciones y render a PNG.
 */

export type IconKind = 'site' | 'lb' | 'router' | 'ap' | 'ptp' | 'client'

export interface IconSpec {
  styleId: string
  filename: string
  kind: IconKind
  bgHex: string
  ringHex: string
  scale: number
}

export const ICON_SPECS: IconSpec[] = [
  { styleId: 'site', filename: 'icons/site.png', kind: 'site', bgHex: '#0ea5e9', ringHex: '#e0f2fe', scale: 1.05 },

  { styleId: 'lb_online', filename: 'icons/lb_online.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#10b981', scale: 1.15 },
  { styleId: 'lb_degraded', filename: 'icons/lb_degraded.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#f59e0b', scale: 1.15 },
  { styleId: 'lb_offline', filename: 'icons/lb_offline.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#ef4444', scale: 1.15 },
  { styleId: 'lb_unknown', filename: 'icons/lb_unknown.png', kind: 'lb', bgHex: '#7c3aed', ringHex: '#94a3b8', scale: 1.15 },

  { styleId: 'router_online', filename: 'icons/router_online.png', kind: 'router', bgHex: '#2563eb', ringHex: '#10b981', scale: 1.15 },
  { styleId: 'router_degraded', filename: 'icons/router_degraded.png', kind: 'router', bgHex: '#2563eb', ringHex: '#f59e0b', scale: 1.15 },
  { styleId: 'router_offline', filename: 'icons/router_offline.png', kind: 'router', bgHex: '#2563eb', ringHex: '#ef4444', scale: 1.15 },
  { styleId: 'router_unknown', filename: 'icons/router_unknown.png', kind: 'router', bgHex: '#2563eb', ringHex: '#94a3b8', scale: 1.15 },

  { styleId: 'ap_online', filename: 'icons/ap_online.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#10b981', scale: 1.05 },
  { styleId: 'ap_degraded', filename: 'icons/ap_degraded.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#f59e0b', scale: 1.05 },
  { styleId: 'ap_offline', filename: 'icons/ap_offline.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#ef4444', scale: 1.05 },
  { styleId: 'ap_unknown', filename: 'icons/ap_unknown.png', kind: 'ap', bgHex: '#ea580c', ringHex: '#94a3b8', scale: 1.05 },

  { styleId: 'ptp_online', filename: 'icons/ptp_online.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#10b981', scale: 1.05 },
  { styleId: 'ptp_degraded', filename: 'icons/ptp_degraded.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#f59e0b', scale: 1.05 },
  { styleId: 'ptp_offline', filename: 'icons/ptp_offline.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#ef4444', scale: 1.05 },
  { styleId: 'ptp_unknown', filename: 'icons/ptp_unknown.png', kind: 'ptp', bgHex: '#0d9488', ringHex: '#94a3b8', scale: 1.05 },

  { styleId: 'client_online', filename: 'icons/client_online.png', kind: 'client', bgHex: '#10b981', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_offline', filename: 'icons/client_offline.png', kind: 'client', bgHex: '#ef4444', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_suspended', filename: 'icons/client_suspended.png', kind: 'client', bgHex: '#f59e0b', ringHex: '#ffffff', scale: 0.78 },
  { styleId: 'client_unknown', filename: 'icons/client_unknown.png', kind: 'client', bgHex: '#64748b', ringHex: '#ffffff', scale: 0.78 },
]

/** Renderiza un icono PNG nítido (64x64) en canvas para incrustarlo dentro del KMZ. */
export async function renderIconPng(spec: IconSpec): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const cx = size / 2
  const cy = size / 2
  const r = spec.kind === 'client' ? 18 : 24

  // Sombra suave
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 5
  ctx.shadowOffsetY = 2

  // Fondo del marcador
  ctx.beginPath()
  if (spec.kind === 'lb') {
    // Diamante / rombo para Balanceador
    ctx.moveTo(cx, cy - r - 2)
    ctx.lineTo(cx + r + 2, cy)
    ctx.lineTo(cx, cy + r + 2)
    ctx.lineTo(cx - r - 2, cy)
    ctx.closePath()
  } else if (spec.kind === 'router') {
    // Cuadrado redondeado para Router
    const left = cx - r
    const top = cy - r
    const w = r * 2
    const rad = 10
    ctx.moveTo(left + rad, top)
    ctx.arcTo(left + w, top, left + w, top + w, rad)
    ctx.arcTo(left + w, top + w, left, top + w, rad)
    ctx.arcTo(left, top + w, left, top, rad)
    ctx.arcTo(left, top, left + w, top, rad)
    ctx.closePath()
  } else {
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
  }
  ctx.fillStyle = spec.bgHex
  ctx.fill()
  ctx.restore()

  // Borde de estado
  ctx.lineWidth = spec.kind === 'client' ? 4 : 5
  ctx.strokeStyle = spec.ringHex
  ctx.stroke()

  // Glifo interior en blanco
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = 3
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (spec.kind === 'site') {
    // Torre de telecomunicaciones
    ctx.beginPath()
    ctx.moveTo(cx, cy - 13)
    ctx.lineTo(cx - 8, cy + 12)
    ctx.moveTo(cx, cy - 13)
    ctx.lineTo(cx + 8, cy + 12)
    ctx.moveTo(cx - 5, cy + 3)
    ctx.lineTo(cx + 5, cy + 3)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy - 13, 3, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'lb') {
    // Líneas convergentes de balanceo
    ctx.beginPath()
    ctx.moveTo(cx - 10, cy - 6)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx - 10, cy + 6)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + 11, cy)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx + 11, cy, 3, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'router') {
    // Chasis de router + 2 antenas
    ctx.strokeRect(cx - 12, cy - 2, 24, 12)
    ctx.beginPath()
    ctx.moveTo(cx - 6, cy - 2)
    ctx.lineTo(cx - 8, cy - 12)
    ctx.moveTo(cx + 6, cy - 2)
    ctx.lineTo(cx + 8, cy - 12)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx - 6, cy + 4, 2, 0, Math.PI * 2)
    ctx.arc(cx, cy + 4, 2, 0, Math.PI * 2)
    ctx.fill()
  } else if (spec.kind === 'ap') {
    // Ondas RF sectoriales
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 3.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 9, -Math.PI * 0.8, -Math.PI * 0.2)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy + 4, 15, -Math.PI * 0.8, -Math.PI * 0.2)
    ctx.stroke()
  } else if (spec.kind === 'ptp') {
    // Enlace direccional PtP
    ctx.beginPath()
    ctx.moveTo(cx - 11, cy)
    ctx.lineTo(cx + 11, cy)
    ctx.moveTo(cx + 5, cy - 6)
    ctx.lineTo(cx + 11, cy)
    ctx.lineTo(cx + 5, cy + 6)
    ctx.moveTo(cx - 5, cy - 6)
    ctx.lineTo(cx - 11, cy)
    ctx.lineTo(cx - 5, cy + 6)
    ctx.stroke()
  } else {
    // Punto interior del cliente
    ctx.beginPath()
    ctx.arc(cx, cy, 5, 0, Math.PI * 2)
    ctx.fill()
  }

  return new Promise<Uint8Array | null>((resolve) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        resolve(null)
        return
      }
      resolve(new Uint8Array(await blob.arrayBuffer()))
    }, 'image/png')
  })
}
