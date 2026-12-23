/**
 * Pestaña de estaciones y clientes vinculados.
 */
import { Dispatch, SetStateAction } from 'react'
import { NavigateFunction } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Link2, RefreshCw, Search, Users } from 'lucide-react'
import { type AccessPointDeviceDetail } from '@/services/accessPoints'
import { dbm, formatUptime, mbps, pct, signalTone, TONE_TEXT } from '@/pages/clients/snmpFormat'
import type { ApTab, LinkAllMutation, LinkFeedback, LinkOneMutation, PollMutation } from '../apProfileTypes'
interface ApStationsTabSectionProps {
  ap: AccessPointDeviceDetail
  effectiveTab: ApTab
  filteredStations: AccessPointDeviceDetail['stations']
  linkAllMutation: LinkAllMutation
  linkOneMutation: LinkOneMutation
  linkableCount: number
  linkingClientId: string | null
  linkFeedback: LinkFeedback | null
  setLinkFeedback: Dispatch<SetStateAction<LinkFeedback | null>>
  stationSearch: string
  setStationSearch: Dispatch<SetStateAction<string>>
  navigate: NavigateFunction
  pollMutation: PollMutation
}

export function ApStationsTabSection({ ap, effectiveTab, filteredStations, linkAllMutation, linkOneMutation, linkableCount, linkingClientId, linkFeedback, setLinkFeedback, stationSearch, setStationSearch, navigate, pollMutation }: ApStationsTabSectionProps) {
  return (
    <>
      {/* ── TAB: ESTACIONES / CLIENTES ── */}
      {effectiveTab === 'stations' && (
        <div className="space-y-6">
          <div className="glass-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Users className="w-4 h-4 text-cyan-400" />
                  Estaciones conectadas (SNMP)
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Las estaciones cuya IP coincide con un cliente sin AP asignado pueden vincularse directamente desde aquí.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ap.active && linkableCount > 0 && (
                  <button
                    type="button"
                    disabled={linkAllMutation.isPending || linkOneMutation.isPending}
                    onClick={() => linkAllMutation.mutate()}
                    className="btn-primary text-xs py-1.5 px-3 cursor-pointer"
                    title="Vincular todas las estaciones cuya IP coincide con un cliente sin AP asociado"
                  >
                    {linkAllMutation.isPending ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    Vincular disponibles ({linkableCount})
                  </button>
                )}
                {ap.stations.length > 0 && (
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={stationSearch}
                      onChange={(e) => setStationSearch(e.target.value)}
                      placeholder="Filtrar por estación, MAC, IP o cliente..."
                      className="input-field pl-8 text-xs py-1.5"
                    />
                  </div>
                )}
              </div>
            </div>

            {linkFeedback && (
              <div
                role={linkFeedback.type === 'error' ? 'alert' : 'status'}
                className={`rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between gap-3 ${linkFeedback.type === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
                  }`}
              >
                <span className="flex items-center gap-2">
                  {linkFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  {linkFeedback.text}
                </span>
                <button
                  type="button"
                  onClick={() => setLinkFeedback(null)}
                  className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
            )}

            {ap.stations.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border/50 rounded-xl">
                No hay estaciones reportadas por SNMP en la última lectura.
                {ap.ip && (
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => pollMutation.mutate()}
                      className="text-brand-400 hover:underline font-medium cursor-pointer"
                    >
                      Consultar SNMP ahora
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Estación / MAC</th>
                      <th>IP</th>
                      <th>Señal / Ruido</th>
                      <th>CCQ</th>
                      <th>TX / RX</th>
                      <th>Distancia</th>
                      <th>Conectado</th>
                      <th>Cliente / Vínculo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStations.map((st, idx) => {
                      const mc = st.matched_client
                      const isLinkingThis = linkOneMutation.isPending && linkingClientId === mc?.client_id
                      return (
                        <tr key={st.mac || `${st.name}-${idx}`}>
                          <td>
                            <p className="font-medium text-foreground text-xs">{st.name || 'Sin nombre'}</p>
                            <p className="font-mono text-[11px] text-muted-foreground">{st.mac || '—'}</p>
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">{st.ip || '—'}</td>
                          <td className="font-mono text-xs">
                            <span className={`font-semibold ${TONE_TEXT[signalTone(st.signal_dbm)]}`}>
                              {dbm(st.signal_dbm)}
                            </span>
                            {st.noise_dbm != null && (
                              <span className="text-muted-foreground"> / {dbm(st.noise_dbm)}</span>
                            )}
                          </td>
                          <td className="font-mono text-xs">
                            {st.ccq != null ? (
                              <span
                                className="inline-flex items-center gap-1"
                                title={
                                  st.ccq_source === 'cpe'
                                    ? 'CCQ leído desde la antena del cliente (este AP no reporta CCQ por estación)'
                                    : 'CCQ reportado directamente por el AP'
                                }
                              >
                                <span>{pct(st.ccq)}</span>
                                {st.ccq_source === 'cpe' && (
                                  <span className="rounded bg-secondary/70 border border-border/60 px-1 py-0.2 text-[9px] font-sans uppercase text-muted-foreground">
                                    CPE
                                  </span>
                                )}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">
                            {mbps(st.tx_rate_mbps)} / {mbps(st.rx_rate_mbps)}
                          </td>
                          <td className="font-mono text-xs text-muted-foreground">
                            {st.distance_m != null
                              ? st.distance_m >= 1000
                                ? `${(st.distance_m / 1000).toFixed(2)} km`
                                : `${st.distance_m} m`
                              : '—'}
                          </td>
                          <td className="text-xs text-muted-foreground">{formatUptime(st.uptime_seconds)}</td>
                          <td>
                            {st.link_status === 'linked_here' && mc ? (
                              <div className="flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs font-medium text-emerald-300 hover:underline text-left cursor-pointer truncate max-w-[180px]"
                                  title={`${mc.full_name} (${mc.cedula}) — Ya vinculado a este AP`}
                                >
                                  {mc.full_name}
                                </button>
                              </div>
                            ) : st.link_status === 'linkable' && mc && st.ip ? (
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs text-foreground hover:text-brand-400 hover:underline text-left cursor-pointer truncate max-w-[160px]"
                                  title={`${mc.full_name} (${mc.cedula})`}
                                >
                                  {mc.full_name}
                                </button>
                                <button
                                  type="button"
                                  disabled={!ap.active || linkOneMutation.isPending || linkAllMutation.isPending}
                                  onClick={() =>
                                    linkOneMutation.mutate({
                                      clientId: mc.client_id,
                                      clientName: mc.full_name,
                                      stationIp: st.ip!,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-brand-500/40 bg-brand-500/15 px-2.5 py-1 text-[11px] font-semibold text-brand-300 hover:bg-brand-500/25 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
                                  title={`Vincular «${mc.full_name}» a este AP`}
                                >
                                  {isLinkingThis ? (
                                    <RefreshCw className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Link2 className="w-3 h-3" />
                                  )}
                                  Vincular
                                </button>
                              </div>
                            ) : st.link_status === 'linked_other' && mc ? (
                              <div className="space-y-0.5">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/clients/${mc.client_id}`)}
                                  className="text-xs text-muted-foreground hover:text-foreground hover:underline text-left cursor-pointer truncate max-w-[180px] block"
                                  title={`${mc.full_name} (${mc.cedula})`}
                                >
                                  {mc.full_name}
                                </button>
                                <span className="inline-block rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  Asociado a {mc.current_ap_name || 'otro AP'}
                                </span>
                              </div>
                            ) : st.link_status === 'ambiguous' ? (
                              <span className="text-[11px] text-amber-400/90">IP repetida en varios clientes</span>
                            ) : st.link_status === 'no_match' ? (
                              <span className="text-[11px] text-muted-foreground/80">Sin coincidencia</span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground/60">Sin IP</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {ap.linked_clients.length > 0 && (
            <div className="glass-card p-5 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">
                Clientes vinculados ({ap.linked_clients.length})
              </h3>
              <div className="border border-border/60 rounded-xl overflow-x-auto bg-background/20">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Cliente</th>
                      <th>Cédula</th>
                      <th>IP</th>
                      <th>Servicio</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ap.linked_clients.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => navigate(`/clients/${c.id}`)}
                        className="cursor-pointer hover:bg-secondary/40"
                      >
                        <td className="font-medium text-foreground text-xs">{c.full_name}</td>
                        <td className="font-mono text-xs text-muted-foreground">{c.cedula}</td>
                        <td className="font-mono text-xs text-muted-foreground">{c.ip || '—'}</td>
                        <td>
                          <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] ${c.active
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                            : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                            }`}>
                            {c.active ? 'Activo' : 'Suspendido'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )
}
