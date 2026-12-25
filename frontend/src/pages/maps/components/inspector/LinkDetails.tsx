/**
 * Detalle de un enlace en el panel de inspección (tipo, perfil y acciones).
 */
import { useState } from 'react'
import { Activity, ArrowRight, Link2, Mountain, Save, Signal } from 'lucide-react'
import { bearingDeg } from '../../radio/geo'
import { formatBps, formatDistance, haversineMeters, LINK_KIND_COLOR, LINK_KIND_LABEL, signalColor, type LinkKind, type NodeType, type SnapshotAccessPoint, type SnapshotLink, type TopologySnapshot } from '../../types'
import { MetricBox, NodeChip, PanelHeader } from './shared'
import { TerrainProfileChart } from './TerrainProfileChart'

export function LinkDetails({
  link,
  snapshot,
  saving,
  onClose,
  onFocusNode,
  onUpdate,
  onMaterialize,
  onOpenRfProfile,
}: {
  link: SnapshotLink | undefined
  snapshot: TopologySnapshot
  saving: boolean
  onClose: () => void
  onFocusNode: (type: NodeType, id: string) => void
  onUpdate?: (id: string, patch: { kind?: LinkKind; label?: string | null }) => void
  onMaterialize?: (link: SnapshotLink) => void
  onOpenRfProfile?: () => void
}) {
  const [kind, setKind] = useState<LinkKind>(link?.kind ?? 'ap')
  const [label, setLabel] = useState(link?.label ?? '')
  const linkKey = `${link?.id ?? ''}|${link?.kind ?? ''}|${link?.label ?? ''}`
  const [prevLinkKey, setPrevLinkKey] = useState(linkKey)
  if (prevLinkKey !== linkKey) {
    setPrevLinkKey(linkKey)
    if (link) {
      setKind(link.kind)
      setLabel(link.label ?? '')
    }
  }

  if (!link) return null

  const resolve = (type: NodeType, id: string) => {
    if (type === 'load_balancer') {
      const lb = snapshot.load_balancers.find((x) => x.id === id)
      return lb ? { name: lb.name, lat: lb.latitude, lng: lb.longitude, sub: lb.ip, ap: undefined as SnapshotAccessPoint | undefined } : null
    }
    if (type === 'router') {
      const r = snapshot.routers.find((x) => x.id === id)
      return r ? { name: r.name, lat: r.latitude, lng: r.longitude, sub: r.lan_ip || r.ip, ap: undefined as SnapshotAccessPoint | undefined } : null
    }
    if (type === 'ap') {
      const a = snapshot.access_points.find((x) => x.id === id)
      return a ? { name: a.name, lat: a.latitude, lng: a.longitude, sub: a.ip ?? undefined, ap: a } : null
    }
    const c = snapshot.clients.find((x) => x.id === id)
    return c ? { name: c.full_name, lat: c.latitude, lng: c.longitude, sub: c.ip ?? undefined, ap: undefined as SnapshotAccessPoint | undefined } : null
  }

  const src = resolve(link.source_type, link.source_id)
  const dst = resolve(link.target_type, link.target_id)
  const hasGeo = src?.lat != null && src.lng != null && dst?.lat != null && dst.lng != null
  const distM = hasGeo ? haversineMeters([src!.lat!, src!.lng!], [dst!.lat!, dst!.lng!]) : null
  const azimuth = hasGeo ? bearingDeg([src!.lat!, src!.lng!], [dst!.lat!, dst!.lng!]) : null
  const rfAp = src?.ap ?? dst?.ap
  const dirty = kind !== link.kind || (label.trim() || null) !== (link.label || null)

  return (
    <>
      <PanelHeader
        icon={Link2}
        iconBg="bg-cyan-600"
        kicker={link.derived ? 'Enlace automático (derivado)' : 'Enlace guardado'}
        title={link.label || LINK_KIND_LABEL[link.kind]}
        onClose={onClose}
      />
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Extremos</div>
          {src && (
            <NodeChip
              label={src.name}
              sub={`Origen · ${src.sub ?? link.source_type}`}
              onClick={() => onFocusNode(link.source_type, link.source_id)}
            />
          )}
          <div className="flex justify-center">
            <ArrowRight className="h-4 w-4 rotate-90 text-muted-foreground" />
          </div>
          {dst && (
            <NodeChip
              label={dst.name}
              sub={`Destino · ${dst.sub ?? link.target_type}`}
              onClick={() => onFocusNode(link.target_type, link.target_id)}
            />
          )}
        </div>

        {/* Perfil geográfico y RF del enlace */}
        <div className="rounded-lg border border-border/50 bg-secondary/25 p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
            <span className="flex items-center gap-1.5">
              <Signal className="h-3.5 w-3.5" /> Perfil del enlace
            </span>
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
              style={{ backgroundColor: `${LINK_KIND_COLOR[link.kind]}cc` }}
            >
              {LINK_KIND_LABEL[link.kind]}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <MetricBox label="Distancia" value={distM != null ? formatDistance(distM) : 'Sin GPS'} />
            <MetricBox label="Azimut" value={azimuth != null ? `${azimuth.toFixed(1)}°` : '—'} />
            {rfAp?.frequency_mhz && (
              <MetricBox
                label="Frecuencia"
                value={`${rfAp.frequency_mhz} MHz${rfAp.channel_width_mhz ? ` (${rfAp.channel_width_mhz})` : ''}`}
              />
            )}
            {rfAp?.signal_dbm != null && (
              <MetricBox label="Señal RF" value={`${rfAp.signal_dbm.toFixed(0)} dBm`} accent={signalColor(rfAp.signal_dbm)} />
            )}
            {rfAp?.ccq != null && <MetricBox label="CCQ" value={`${rfAp.ccq.toFixed(0)}%`} />}
            {(rfAp?.rx_bps != null || rfAp?.tx_bps != null) && (
              <MetricBox label="Tráfico" value={`↓${formatBps(rfAp.rx_bps)}`} accent="#38bdf8" />
            )}
          </div>
          {onOpenRfProfile && (
            <button
              type="button"
              onClick={onOpenRfProfile}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors"
            >
              <Signal className="h-3.5 w-3.5" /> Abrir Perfil Terreno / Fresnel
            </button>
          )}
        </div>

        {hasGeo && src && dst && (
          <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              <Mountain className="h-3.5 w-3.5" /> Perfil del terreno
            </div>
            <TerrainProfileChart
              a={{ lat: src.lat!, lng: src.lng!, heightM: src.ap?.antenna_height_m ?? 10 }}
              b={{ lat: dst.lat!, lng: dst.lng!, heightM: dst.ap?.antenna_height_m ?? 10 }}
              freqMhz={rfAp?.frequency_mhz ?? null}
            />
          </div>
        )}

        {/* Edición de tipo y etiqueta para enlaces guardados */}
        {!link.derived && onUpdate && (
          <div className="space-y-3 rounded-lg border border-border/50 bg-secondary/20 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Propiedades</div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Tipo de enlace</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as LinkKind)}
                className="input-field py-1.5 text-xs cursor-pointer"
              >
                {(Object.keys(LINK_KIND_LABEL) as LinkKind[]).map((k) => (
                  <option key={k} value={k}>
                    {LINK_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Etiqueta (ej. VLAN, puerto, distancia)</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Ej. SFP1 · 10G / PtP 5.8 GHz"
                className="input-field py-1.5 text-xs"
              />
            </div>
            {dirty && (
              <button
                type="button"
                disabled={saving}
                onClick={() => onUpdate(link.id, { kind, label: label.trim() || null })}
                className="btn-primary w-full justify-center py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5" /> Guardar cambios
              </button>
            )}
          </div>
        )}

        {link.derived && onMaterialize && (
          <div className="rounded-lg border border-dashed border-border/70 p-3 text-xs text-muted-foreground space-y-2">
            <p>
              Este enlace se genera automáticamente desde la configuración de los equipos. Puedes guardarlo para personalizar su tipo, etiqueta o reconectarlo.
            </p>
            <button
              type="button"
              disabled={saving}
              onClick={() => onMaterialize(link)}
              className="btn-secondary w-full justify-center py-1.5 text-xs"
            >
              <Activity className="h-3.5 w-3.5" /> Guardar como enlace editable
            </button>
          </div>
        )}
      </div>

    </>
  )
}

