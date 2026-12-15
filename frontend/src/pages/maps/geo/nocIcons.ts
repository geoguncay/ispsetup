/**
 * Iconos NOC de alto contraste para Leaflet con indicador de estado en vivo y selección.
 */
import L from 'leaflet'
import { statusHex } from '../types'

const cache = new Map<string, L.DivIcon>()

export function nocLoadBalancerIcon(status: string, selected: boolean): L.DivIcon {
  const key = `lb:${status}:${selected}`
  const hit = cache.get(key)
  if (hit) return hit
  const dot = statusHex(status)
  const isDown = status === 'offline' || status === 'no_internet'
  const ring = selected
    ? 'box-shadow:0 0 0 4px rgba(167,139,250,0.45),0 6px 14px rgba(0,0,0,0.5);'
    : isDown
      ? 'box-shadow:0 0 0 3px rgba(239,68,68,0.55),0 4px 12px rgba(0,0,0,0.5);'
      : 'box-shadow:0 4px 12px rgba(0,0,0,0.45);'
  const icon = L.divIcon({
    className: '',
    html: `<div style="position:relative;width:40px;height:40px;display:flex;align-items:center;justify-content:center;">
      <div style="width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,#7c3aed,#5b21b6);border:2px solid ${selected ? '#e9d5ff' : isDown ? '#fca5a5' : 'rgba(255,255,255,0.85)'};display:flex;align-items:center;justify-content:center;${ring}">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/>
          <polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/>
          <line x1="4" y1="4" x2="9" y2="9"/>
        </svg>
      </div>
      <span style="position:absolute;top:0;right:0;width:11px;height:11px;border-radius:9999px;background:${dot};border:2px solid #0a0f1c;"></span>
    </div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  })
  cache.set(key, icon)
  return icon
}

export function nocRouterIcon(status: string, selected: boolean): L.DivIcon {
  const key = `rt:${status}:${selected}`
  const hit = cache.get(key)
  if (hit) return hit
  const dot = statusHex(status)
  const isDown = status === 'offline' || status === 'no_internet'
  const ring = selected
    ? 'box-shadow:0 0 0 4px rgba(96,165,250,0.45),0 6px 14px rgba(0,0,0,0.5);'
    : isDown
      ? 'box-shadow:0 0 0 3px rgba(239,68,68,0.55),0 4px 12px rgba(0,0,0,0.5);'
      : 'box-shadow:0 4px 12px rgba(0,0,0,0.45);'
  const icon = L.divIcon({
    className: '',
    html: `<div style="position:relative;width:40px;height:40px;display:flex;align-items:center;justify-content:center;">
      <div style="width:36px;height:36px;border-radius:9999px;background:linear-gradient(135deg,#2563eb,#1d4ed8);border:2px solid ${selected ? '#bfdbfe' : isDown ? '#fca5a5' : 'rgba(255,255,255,0.85)'};display:flex;align-items:center;justify-content:center;${ring}">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="13" width="20" height="7" rx="2"/>
          <path d="M6 13V8M18 13V8"/>
          <circle cx="7" cy="16.5" r="1" fill="#86efac" stroke="none"/>
          <circle cx="11" cy="16.5" r="1" fill="white" stroke="none"/>
          <circle cx="15" cy="16.5" r="1" fill="white" stroke="none"/>
        </svg>
      </div>
      <span style="position:absolute;top:0;right:0;width:11px;height:11px;border-radius:9999px;background:${dot};border:2px solid #0a0f1c;"></span>
    </div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  })
  cache.set(key, icon)
  return icon
}

export function nocApIcon(
  role: 'ap' | 'station',
  status: string,
  rotationDeg: number,
  selected: boolean,
  draggable = false,
): L.DivIcon {
  const rotBucket = Math.round(rotationDeg / 5) * 5
  const key = `ap:${role}:${status}:${rotBucket}:${selected}:${draggable}`
  const hit = cache.get(key)
  if (hit) return hit
  const bg = role === 'station' ? 'linear-gradient(135deg,#0d9488,#0f766e)' : 'linear-gradient(135deg,#f97316,#ea580c)'
  const dot = statusHex(status)
  const isDown = status === 'offline' || status === 'no_internet'
  const ringColor = role === 'station' ? 'rgba(45,212,191,0.55)' : 'rgba(251,146,60,0.55)'
  const ring = selected
    ? `box-shadow:0 0 0 4px ${ringColor},0 6px 14px rgba(0,0,0,0.5);`
    : isDown
      ? 'box-shadow:0 0 0 3px rgba(239,68,68,0.55),0 4px 12px rgba(0,0,0,0.5);'
      : draggable
        ? 'box-shadow:0 0 0 3px rgba(251,191,36,0.38),0 4px 12px rgba(0,0,0,0.45);'
        : 'box-shadow:0 4px 12px rgba(0,0,0,0.45);'
  const cursor = draggable ? 'cursor:grab;' : ''

  const icon = L.divIcon({
    className: '',
    html: `<div style="position:relative;width:36px;height:36px;display:flex;align-items:center;justify-content:center;${cursor}">
      <div style="width:32px;height:32px;border-radius:9999px;background:${bg};border:2px solid ${selected ? '#fff' : isDown ? '#fca5a5' : 'rgba(255,255,255,0.85)'};display:flex;align-items:center;justify-content:center;transform:rotate(${rotBucket}deg);${ring}">
        <svg viewBox="0 0 36 36" width="28" height="28">
          <g stroke="white" stroke-width="2.2" stroke-linecap="round" fill="none">
            <path d="M10.5 14.5a10.5 10.5 0 0 1 15 0M13.3 17.6a6.4 6.4 0 0 1 9.4 0"/>
          </g>
          <circle cx="18" cy="22" r="2.2" fill="white"/>
        </svg>
      </div>
      <span style="position:absolute;top:0;right:0;width:10px;height:10px;border-radius:9999px;background:${dot};border:2px solid #0a0f1c;"></span>
    </div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  })
  cache.set(key, icon)
  return icon
}

export function nocClientIcon(
  active: boolean,
  connectionOnline: boolean | null,
  medium: string,
  selected: boolean,
  draggable = false,
  moving = false,
): L.DivIcon {
  const key = `cli:${active}:${connectionOnline}:${medium}:${selected}:${draggable}:${moving}`
  const hit = cache.get(key)
  if (hit) return hit

  const fill = !active
    ? '#f59e0b'
    : connectionOnline === false
      ? '#ef4444'
      : medium === 'fiber'
        ? '#06b6d4'
        : '#10b981'

  const dotSize = moving ? 20 : selected ? 18 : draggable ? 16 : 14
  const boxSize = draggable || moving || selected ? 32 : 24
  const ring = moving
    ? 'box-shadow:0 0 0 6px rgba(56,189,248,0.45),0 0 0 2px #ffffff,0 4px 12px rgba(0,0,0,0.55);'
    : selected
      ? 'box-shadow:0 0 0 4px rgba(56,189,248,0.45),0 2px 8px rgba(0,0,0,0.45);'
      : draggable
        ? 'box-shadow:0 0 0 3px rgba(251,191,36,0.35),0 2px 6px rgba(0,0,0,0.45);'
        : 'box-shadow:0 2px 6px rgba(0,0,0,0.45);'
  const cursor = moving || draggable ? 'cursor:grab;' : ''

  const icon = L.divIcon({
    className: '',
    html: `<div style="width:${boxSize}px;height:${boxSize}px;display:flex;align-items:center;justify-content:center;${cursor}">
      <div style="width:${dotSize}px;height:${dotSize}px;border-radius:9999px;background:${fill};border:2.5px solid ${selected || moving ? '#ffffff' : 'rgba(15,23,42,0.92)'};${ring}"></div>
    </div>`,
    iconSize: [boxSize, boxSize],
    iconAnchor: [boxSize / 2, boxSize / 2],
  })
  cache.set(key, icon)
  return icon
}

/** Pin circular oscuro para el punto de clic derecho (menú contextual en el mapa). */
export function nocContextPinIcon(): L.DivIcon {
  const key = 'context-pin'
  const hit = cache.get(key)
  if (hit) return hit
  const icon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
      <div style="width:26px;height:26px;border-radius:9999px;background:#334155;border:2px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="white" stroke="none">
          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/>
        </svg>
      </div>
    </div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
  cache.set(key, icon)
  return icon
}

/** Handle principal (punta del eje central) para girar y extender el cono de cobertura de un AP. */
export function nocSectorTipHandleIcon(): L.DivIcon {
  const key = 'sector-tip-handle'
  const hit = cache.get(key)
  if (hit) return hit
  const icon = L.divIcon({
    className: '',
    html: `<div style="width:32px;height:32px;display:flex;align-items:center;justify-content:center;cursor:grab;">
      <div style="width:18px;height:18px;border-radius:9999px;background:#0284c7;border:2.5px solid #ffffff;box-shadow:0 0 0 3px rgba(56,189,248,0.35),0 3px 10px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;">
        <div style="width:5px;height:5px;border-radius:9999px;background:#ffffff;"></div>
      </div>
    </div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  })
  cache.set(key, icon)
  return icon
}

/** Handle lateral (bordes del arco) para abrir o cerrar la apertura (beamwidth) del cono de un AP. */
export function nocSectorEdgeHandleIcon(): L.DivIcon {
  const key = 'sector-edge-handle'
  const hit = cache.get(key)
  if (hit) return hit
  const icon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;cursor:grab;">
      <div style="width:13px;height:13px;border-radius:9999px;background:#ffffff;border:2.5px solid #0284c7;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></div>
    </div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
  cache.set(key, icon)
  return icon
}

/** Marcador de Torre / Grupo de equipos colocalizados con contador, puntos de tipo y estado crítico. */
export function nocTowerClusterIcon(
  count: number,
  worstStatus: 'offline' | 'degraded' | 'online' | 'unknown',
  offlineCount: number,
  typeColors: string[],
  isLight = false,
): L.DivIcon {
  const colorsKey = typeColors.join(',')
  const key = `tower:${count}:${worstStatus}:${offlineCount}:${colorsKey}:${isLight}`
  const hit = cache.get(key)
  if (hit) return hit

  const isDown = worstStatus === 'offline'
  const isWarn = worstStatus === 'degraded'
  const dot = statusHex(worstStatus)
  const bg = isLight
    ? 'linear-gradient(135deg,#ffffff,#f1f5f9)'
    : 'linear-gradient(135deg,#1e293b,#0f172a)'
  const fg = isLight ? '#0f172a' : '#f8fafc'
  const border = isDown ? '#ef4444' : isWarn ? '#f59e0b' : isLight ? '#0284c7' : '#38bdf8'
  const shadow = isDown
    ? '0 0 0 4px rgba(239,68,68,0.35),0 6px 16px rgba(0,0,0,0.45)'
    : '0 0 0 3px rgba(56,189,248,0.22),0 6px 16px rgba(0,0,0,0.4)'

  const dotsHtml = typeColors
    .slice(0, 4)
    .map(
      (c) =>
        `<span style="width:5px;height:5px;border-radius:9999px;background:${c};display:inline-block;"></span>`,
    )
    .join('')

  const badgeHtml =
    offlineCount > 0
      ? `<span style="position:absolute;top:-3px;right:-3px;min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#ef4444;color:#ffffff;font-size:9px;font-weight:700;font-family:JetBrains Mono,monospace;display:flex;align-items:center;justify-content:center;border:2px solid #0a0f1c;">${offlineCount}</span>`
      : `<span style="position:absolute;top:0;right:0;width:11px;height:11px;border-radius:9999px;background:${dot};border:2px solid #0a0f1c;"></span>`

  const icon = L.divIcon({
    className: '',
    html: `<div style="position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
      <div style="width:40px;height:40px;border-radius:12px;background:${bg};border:2px solid ${border};box-shadow:${shadow};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;">
        <span style="font-size:13px;font-weight:800;line-height:1;color:${fg};font-family:JetBrains Mono,monospace;">${count}</span>
        <span style="display:flex;align-items:center;gap:2px;">${dotsHtml}</span>
      </div>
      ${badgeHtml}
    </div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  })
  cache.set(key, icon)
  return icon
}

/** Hub central compacto cuando una Torre está desplegada en abanico (spiderfy). */
export function nocSpiderHubIcon(isLight = false): L.DivIcon {
  const key = `spider-hub:${isLight}`
  const hit = cache.get(key)
  if (hit) return hit
  const bg = isLight ? '#ffffff' : '#0f172a'
  const fg = isLight ? '#0f172a' : '#f8fafc'
  const border = isLight ? '#0284c7' : '#38bdf8'
  const icon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
      <div style="width:24px;height:24px;border-radius:9999px;background:${bg};border:2px solid ${border};box-shadow:0 3px 10px rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="${fg}" stroke-width="2.5" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </div>
    </div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
  cache.set(key, icon)
  return icon
}
