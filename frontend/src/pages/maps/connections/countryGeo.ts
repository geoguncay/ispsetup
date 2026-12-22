/**
 * Geometría de países para el mapa de calor de Conexiones.
 * world-atlas trae polígonos (ids ISO 3166-1 numéricos); world-countries mapea numérico ↔ alpha-2.
 */
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import * as topojson from 'topojson-client'
import worldTopology from 'world-atlas/countries-110m.json'
import worldCountries from 'world-countries'

export interface CountryProps {
  alpha2: string
  name: string
}

let cache: FeatureCollection<Geometry, CountryProps> | null = null

export function getCountryFeatures(): FeatureCollection<Geometry, CountryProps> {
  if (cache) return cache

  const numericToMeta = new Map<string, { alpha2: string; name: string }>()
  for (const c of worldCountries) {
    numericToMeta.set(c.ccn3, { alpha2: c.cca2, name: c.name.common })
  }

  const topo = worldTopology as unknown as Parameters<typeof topojson.feature>[0]
  const collection = topojson.feature(topo, (topo as unknown as { objects: { countries: never } }).objects.countries as never) as unknown as FeatureCollection<Geometry, { name?: string }>

  const features: Feature<Geometry, CountryProps>[] = []
  for (const f of collection.features) {
    const meta = numericToMeta.get(String(f.id).padStart(3, '0'))
    if (!meta) continue // territorios sin código ISO (p. ej. Antártida): no se pintan
    features.push({
      type: 'Feature',
      geometry: unwrapGeometry(f.geometry),
      properties: { alpha2: meta.alpha2, name: meta.name },
    })
  }

  cache = { type: 'FeatureCollection', features }
  return cache
}

/**
 * Un anillo que cruza el antimeridiano (±180°) salta de un lado al otro del mapa y Leaflet lo
 * dibuja como una banda horizontal. Se desenrolla la longitud para que el anillo quede continuo.
 */
function unwrapRing(ring: number[][]): number[][] {
  const out: number[][] = []
  let offset = 0
  let prev: number | null = null
  for (const [lng, lat] of ring) {
    if (prev !== null) {
      const diff = lng - prev
      if (diff > 180) offset -= 360
      else if (diff < -180) offset += 360
    }
    out.push([lng + offset, lat])
    prev = lng
  }
  return out
}

function unwrapGeometry(geometry: Geometry): Geometry {
  if (geometry.type === 'Polygon') {
    return { type: 'Polygon', coordinates: geometry.coordinates.map(unwrapRing) }
  }
  if (geometry.type === 'MultiPolygon') {
    return {
      type: 'MultiPolygon',
      coordinates: geometry.coordinates.map((poly) => poly.map(unwrapRing)),
    }
  }
  return geometry
}

const SPANISH_NAMES = new Map<string, string>(
  worldCountries.map((c) => [c.cca2, c.translations?.spa?.common ?? c.name.common]),
)

/** Nombre corto en español (p. ej. "Reino Unido"), o undefined si no hay traducción. */
export function spanishCountryName(alpha2: string): string | undefined {
  return SPANISH_NAMES.get(alpha2)
}
