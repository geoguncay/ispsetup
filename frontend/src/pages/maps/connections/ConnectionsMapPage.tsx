/**
 * Mapa de Conexiones en 3D: de dónde se conectan los clientes del router (conexiones del firewall).
 * Globo con países sombreados por conexiones y arcos animados hacia el router.
 * La lista por país y los remotos principales van a la derecha y se pueden ocultar.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import Globe, { type GlobeMethods } from 'react-globe.gl'
import { MeshPhongMaterial } from 'three'
import { ChevronsLeft, ChevronsRight, Globe as GlobeIcon, Loader2, RefreshCw, Spline } from 'lucide-react'
import api from '@/services/api'
import { fetchConnectionsMap, type ConnectionCity, type ConnectionsRouter } from '@/services/connections'
import { getCountryFeatures, spanishCountryName } from './countryGeo'

const REFRESH_MS = 30_000
// Escala del mapa de calor: verde (pocas) → amarillo → naranja → rojo (muchas)
const HEAT_STOPS: [number, number, number][] = [
  [34, 197, 94],
  [234, 179, 8],
  [249, 115, 22],
  [239, 68, 68],
]

function heatRgb(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (HEAT_STOPS.length - 1)
  const i = Math.min(HEAT_STOPS.length - 2, Math.floor(x))
  const f = x - i
  const [r1, g1, b1] = HEAT_STOPS[i]
  const [r2, g2, b2] = HEAT_STOPS[i + 1]
  const mix = (a: number, b: number) => Math.round(a + (b - a) * f)
  return [mix(r1, r2), mix(g1, g2), mix(b1, b2)]
}

function countryHeat(count: number, max: number): { t: number; rgb: string } {
  const t = Math.sqrt(count / max)
  const [r, g, b] = heatRgb(t)
  return { t, rgb: `rgb(${r}, ${g}, ${b})` }
}

function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`
  return `${n} B`
}

interface CountryPolygon {
  alpha2: string
  name: string
  geometry: unknown
}

interface ArcDatum {
  city: ConnectionCity
  startLat: number
  startLng: number
  endLat: number
  endLng: number
  stroke: number
}

export function ConnectionsMapPage() {
  const [routerId, setRouterId] = useState<string>('')
  const [showList, setShowList] = useState(true)
  const [showArcs, setShowArcs] = useState(true)
  const globeRef = useRef<GlobeMethods | undefined>(undefined)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  const countryFeatures = useMemo(() => getCountryFeatures(), [])

  const { data: routers = [] } = useQuery<ConnectionsRouter[]>({
    queryKey: ['connections-map', 'routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })

  const selectedId = routerId || routers[0]?.id || ''

  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['connections-map', selectedId],
    queryFn: () => fetchConnectionsMap(selectedId),
    enabled: Boolean(selectedId),
    refetchInterval: REFRESH_MS,
    staleTime: REFRESH_MS / 2,
  })

  // El globo necesita el tamaño real del contenedor
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const routerLat = data?.router.latitude ?? null
  const routerLng = data?.router.longitude ?? null

  // Vista sobre el router: al cargar el globo y cada vez que cambia el router
  const focusRouter = useCallback(() => {
    if (routerLat == null || routerLng == null) return
    globeRef.current?.pointOfView({ lat: routerLat, lng: routerLng, altitude: 2.1 }, 800)
  }, [routerLat, routerLng])

  useEffect(() => {
    focusRouter()
  }, [focusRouter])

  const countryCounts = useMemo(() => {
    const map = new Map<string, { count: number; ips: number; name: string | null }>()
    for (const c of data?.countries ?? []) map.set(c.code, { count: c.count, ips: c.ips, name: c.name })
    return map
  }, [data])

  const maxCountry = useMemo(() => Math.max(1, ...(data?.countries ?? []).map((c) => c.count)), [data])
  const maxCity = useMemo(() => Math.max(1, ...(data?.cities ?? []).map((c) => c.count)), [data])

  const polygons: CountryPolygon[] = useMemo(
    () =>
      countryFeatures.features.map((f) => ({
        alpha2: f.properties.alpha2,
        name: f.properties.name,
        geometry: f.geometry,
      })),
    [countryFeatures],
  )

  const countryName = (p: CountryPolygon) => spanishCountryName(p.alpha2) ?? countryCounts.get(p.alpha2)?.name ?? p.name

  const arcs: ArcDatum[] = useMemo(() => {
    if (routerLat == null || routerLng == null || !data) return []
    return data.cities.map((c) => ({
      city: c,
      startLat: c.latitude,
      startLng: c.longitude,
      endLat: routerLat,
      endLng: routerLng,
      stroke: 0.25 + 0.75 * Math.sqrt(c.count / maxCity),
    }))
  }, [data, routerLat, routerLng, maxCity])

  const routerPoints = useMemo(
    () => (routerLat != null && routerLng != null ? [{ lat: routerLat, lng: routerLng, name: data?.router.name ?? '' }] : []),
    [routerLat, routerLng, data],
  )

  const globeMaterial = useMemo(() => new MeshPhongMaterial({ color: '#0b1a2e', shininess: 4 }), [])

  return (
    <div className="flex h-full flex-col gap-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5 text-xs"
          value={selectedId}
          onChange={(e) => setRouterId(e.target.value)}
          aria-label="Router"
        >
          {routers.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setShowArcs((v) => !v)}
          aria-pressed={showArcs}
          title={showArcs ? 'Ocultar líneas de conexión' : 'Mostrar líneas de conexión'}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${showArcs
            ? 'border-primary/50 bg-primary/15 text-primary'
            : 'border-border/70 text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
            }`}
        >
          <Spline className="h-3.5 w-3.5" />
          {/* {showArcs ? 'Líneas: sí' : 'Líneas: no'} */}
        </button>
        <button
          type="button"
          onClick={() => refetch()}
          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          {/* Actualizar */}
        </button>
        {data && (
          <div className="ml-auto flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>Conexiones: <strong className="text-foreground">{data.total_connections}</strong></span>
            <span>Remotas: <strong className="text-foreground">{data.remote_connections}</strong></span>
            <span>Sin ubicar: <strong className="text-foreground">{data.unlocated_connections}</strong></span>
          </div>
        )}
      </div>

      {data && !data.geoip_available && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Geolocalización no disponible: {data.geoip_error ?? 'base GEOIP_CITY_DB_PATH no configurada'}. Las conexiones se muestran sin ubicar.
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div
          ref={containerRef}
          className="relative min-h-[460px] flex-1 overflow-hidden rounded-xl border border-border/70 bg-[#060911]"
        >
          {!selectedId && (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              No hay routers registrados.
            </div>
          )}
          {isError && (
            <div className="absolute inset-x-0 top-0 z-10 bg-red-500/15 px-3 py-2 text-xs text-red-300">
              {(error as Error)?.message || 'No se pudo leer el firewall del router.'}
            </div>
          )}
          {selectedId && size.width > 0 && (
            <Globe
              ref={globeRef}
              onGlobeReady={focusRouter}
              width={size.width}
              height={size.height}
              backgroundColor="rgba(0,0,0,0)"
              globeImageUrl={null}
              globeMaterial={globeMaterial}
              showAtmosphere
              atmosphereColor="#38bdf8"
              atmosphereAltitude={0.18}
              polygonsData={polygons}
              polygonGeoJsonGeometry="geometry"
              polygonCapColor={(p: object) => {
                const poly = p as CountryPolygon
                const info = countryCounts.get(poly.alpha2)
                if (!info) return 'rgba(30, 58, 95, 0.35)'
                const { t, rgb } = countryHeat(info.count, maxCountry)
                return rgb.replace('rgb(', 'rgba(').replace(')', `, ${0.55 + 0.4 * t})`)
              }}
              polygonSideColor={() => 'rgba(0, 0, 0, 0)'}
              polygonStrokeColor={() => '#0f172a'}
              polygonAltitude={(p: object) => {
                const info = countryCounts.get((p as CountryPolygon).alpha2)
                return info ? 0.005 + 0.06 * Math.sqrt(info.count / maxCountry) : 0.002
              }}
              polygonLabel={(p: object) => {
                const poly = p as CountryPolygon
                const info = countryCounts.get(poly.alpha2)
                if (!info) return ''
                return `<div style="font-size:12px"><b>${countryName(poly)}</b><br/>${info.count} conexiones · ${info.ips} IP${info.ips === 1 ? '' : 's'}</div>`
              }}
              arcsData={showArcs ? arcs : []}
              arcStartLat={(a: object) => (a as ArcDatum).startLat}
              arcStartLng={(a: object) => (a as ArcDatum).startLng}
              arcEndLat={(a: object) => (a as ArcDatum).endLat}
              arcEndLng={(a: object) => (a as ArcDatum).endLng}
              arcColor={() => ['#67e8f9', '#f0abfc']}
              arcStroke={(a: object) => (a as ArcDatum).stroke}
              arcDashLength={0.6}
              arcDashGap={0.15}
              arcDashInitialGap={() => Math.random()}
              arcDashAnimateTime={3200}
              arcCurveResolution={64}
              arcCircularResolution={8}
              arcAltitudeAutoScale={0.35}
              arcLabel={(a: object) => {
                const c = (a as ArcDatum).city
                return `${c.city || c.country_code}: ${c.count} conexiones · ${c.ips} IP${c.ips === 1 ? '' : 's'}`
              }}
              pointsData={routerPoints}
              pointLat="lat"
              pointLng="lng"
              pointColor={() => '#38bdf8'}
              pointAltitude={0.02}
              pointRadius={0.5}
              pointLabel={(p: object) => `<b>${(p as { name: string }).name}</b>`}
            />
          )}
          {data && (
            <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-2 rounded-lg border border-border/70 bg-card/90 px-2.5 py-1.5 text-[10px] text-muted-foreground shadow-lg backdrop-blur-md">
              <span>Pocas</span>
              <div
                className="h-1.5 w-28 rounded-full"
                style={{ background: `linear-gradient(90deg, ${HEAT_STOPS.map((s) => `rgb(${s.join(',')})`).join(', ')})` }}
              />
              <span>Muchas conexiones</span>
            </div>
          )}
          {isFetching && !data && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/40">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          )}
        </div>

        <aside
          className={`flex min-h-0 w-full flex-col gap-3 transition-[width] ${showList ? 'lg:w-80 lg:shrink-0' : 'lg:w-10 lg:shrink-0'
            }`}
        >
          {showList ? (
            <>
              <div className="flex min-h-[200px] flex-1 flex-col overflow-hidden rounded-xl border border-border/70">
                <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
                  <span className="text-xs font-semibold">Países</span>
                  <button
                    type="button"
                    onClick={() => setShowList(false)}
                    title="Ocultar lista"
                    aria-label="Ocultar lista"
                    className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                  >
                    <ChevronsRight className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex-1 overflow-auto text-xs">
                  {data && data.countries.length > 0 ? (
                    <table className="w-full">
                      <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                        <tr>
                          <th className="px-3 py-1.5">País</th>
                          <th className="px-3 py-1.5 text-right">Conexiones</th>
                          <th className="px-3 py-1.5 text-right">IPs</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.countries.map((c) => {
                          const { rgb } = countryHeat(c.count, maxCountry)
                          return (
                            <tr key={c.code} className="border-t border-border/40" style={{ backgroundColor: `${rgb.replace('rgb(', 'rgba(').replace(')', ', 0.12)')}` }}>
                              <td className="px-3 py-1">
                                <span className="inline-flex items-center gap-2">
                                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: rgb }} />
                                  {spanishCountryName(c.code) ?? c.name ?? c.code}
                                </span>
                              </td>
                              <td className="px-3 py-1 text-right font-semibold" style={{ color: rgb }}>{c.count}</td>
                              <td className="px-3 py-1 text-right">{c.ips}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <div className="px-3 py-4 text-muted-foreground">Sin datos todavía.</div>
                  )}
                </div>
              </div>
              {data && data.top_remotes.length > 0 && (
                <div className="rounded-xl border border-border/70 p-3 text-[11px] text-muted-foreground">
                  <div className="mb-1 font-semibold text-foreground">Top remotos</div>
                  {data.top_remotes.slice(0, 5).map((r) => (
                    <div key={r.ip} className="flex justify-between gap-2 py-0.5">
                      <span className="truncate font-mono">{r.ip}</span>
                      <span className="shrink-0">{r.count} · {formatBytes(r.orig_bytes + r.repl_bytes)}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center rounded-xl border border-border/70 py-2">
              <button
                type="button"
                onClick={() => setShowList(true)}
                title="Mostrar lista"
                aria-label="Mostrar lista"
                className="rounded-md p-1 text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
              >
                <ChevronsLeft className="h-4 w-4" />
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
