/**
 * useMapPreferences — Persistencia local (localStorage) de capas visibles, opciones de visualización,
 * mapa base y distribución del lienzo en el workspace de mapas.
 */
import {
  DEFAULT_FILTERS,
  type LayoutDirection,
  type MapFiltersState,
  type MapStyle,
} from '../types'

const STORAGE_KEY = 'noc-map-visual-prefs'

const VALID_MAP_STYLES: readonly MapStyle[] = ['streets', 'satellite', 'topo']
const VALID_LAYOUT_DIRECTIONS: readonly LayoutDirection[] = ['TB', 'LR']

export interface MapVisualPreferences {
  layers: MapFiltersState['layers']
  showSectors: boolean
  sectorOpacity: number
  sectorInvertPalette: boolean
  showTraffic: boolean
  layoutDirection: LayoutDirection
  mapStyle: MapStyle
  hiddenNodes: string[]
}

export const DEFAULT_MAP_PREFERENCES: MapVisualPreferences = {
  layers: { ...DEFAULT_FILTERS.layers },
  showSectors: DEFAULT_FILTERS.showSectors,
  sectorOpacity: DEFAULT_FILTERS.sectorOpacity,
  sectorInvertPalette: DEFAULT_FILTERS.sectorInvertPalette,
  showTraffic: DEFAULT_FILTERS.showTraffic,
  layoutDirection: DEFAULT_FILTERS.layoutDirection,
  mapStyle: 'streets',
  hiddenNodes: [],
}

export function readStoredMapPreferences(): MapVisualPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_MAP_PREFERENCES, layers: { ...DEFAULT_MAP_PREFERENCES.layers } }
    const parsed = JSON.parse(raw) as Partial<MapVisualPreferences> | null
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_MAP_PREFERENCES, layers: { ...DEFAULT_MAP_PREFERENCES.layers } }
    }

    const rawLayers = (parsed.layers && typeof parsed.layers === 'object' ? parsed.layers : {}) as Partial<
      MapFiltersState['layers']
    >

    return {
      layers: {
        load_balancers:
          typeof rawLayers.load_balancers === 'boolean'
            ? rawLayers.load_balancers
            : DEFAULT_FILTERS.layers.load_balancers,
        routers:
          typeof rawLayers.routers === 'boolean' ? rawLayers.routers : DEFAULT_FILTERS.layers.routers,
        aps: typeof rawLayers.aps === 'boolean' ? rawLayers.aps : DEFAULT_FILTERS.layers.aps,
        ptp: typeof rawLayers.ptp === 'boolean' ? rawLayers.ptp : DEFAULT_FILTERS.layers.ptp,
        clients:
          typeof rawLayers.clients === 'boolean' ? rawLayers.clients : DEFAULT_FILTERS.layers.clients,
        links: typeof rawLayers.links === 'boolean' ? rawLayers.links : DEFAULT_FILTERS.layers.links,
      },
      showSectors:
        typeof parsed.showSectors === 'boolean' ? parsed.showSectors : DEFAULT_FILTERS.showSectors,
      sectorOpacity:
        typeof parsed.sectorOpacity === 'number' && Number.isFinite(parsed.sectorOpacity)
          ? Math.max(0.1, Math.min(1, parsed.sectorOpacity))
          : DEFAULT_FILTERS.sectorOpacity,
      sectorInvertPalette:
        typeof parsed.sectorInvertPalette === 'boolean'
          ? parsed.sectorInvertPalette
          : DEFAULT_FILTERS.sectorInvertPalette,
      showTraffic:
        typeof parsed.showTraffic === 'boolean' ? parsed.showTraffic : DEFAULT_FILTERS.showTraffic,
      layoutDirection: VALID_LAYOUT_DIRECTIONS.includes(parsed.layoutDirection as LayoutDirection)
        ? (parsed.layoutDirection as LayoutDirection)
        : DEFAULT_FILTERS.layoutDirection,
      mapStyle: VALID_MAP_STYLES.includes(parsed.mapStyle as MapStyle)
        ? (parsed.mapStyle as MapStyle)
        : 'streets',
      hiddenNodes: Array.isArray(parsed.hiddenNodes)
        ? parsed.hiddenNodes.filter((k): k is string => typeof k === 'string')
        : [],
    }
  } catch {
    return { ...DEFAULT_MAP_PREFERENCES, layers: { ...DEFAULT_MAP_PREFERENCES.layers }, hiddenNodes: [] }
  }
}

export function persistMapPreferences(patch: Partial<MapVisualPreferences>): void {
  const current = readStoredMapPreferences()
  const next: MapVisualPreferences = {
    ...current,
    ...patch,
    layers: patch.layers ? { ...current.layers, ...patch.layers } : current.layers,
    hiddenNodes: patch.hiddenNodes ? [...patch.hiddenNodes] : current.hiddenNodes,
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
}
