import { Shield } from 'lucide-react'

interface PlansTabProps {
  client: any
}

/** Servicios contratados en curso y total de facturación mensual. */
export function PlansTab({ client }: PlansTabProps) {
  return (
                <div className="space-y-6 font-sans">
                  {/* Sección destacada de Servicios Activos */}
                  <div className="glass-card p-5 border border-brand-500/20 bg-brand-500/5 space-y-4">
                    <h3 className="text-sm font-bold text-brand-300 uppercase tracking-wider flex items-center gap-2">
                      <Shield className="w-4 h-4 text-brand-400" /> Servicios Contratados en Curso
                    </h3>
                    <div className="divide-y divide-border/40 text-xs">
                      {/* Plan Base */}
                      <div className="flex justify-between py-2.5 items-center">
                        <div>
                          <span className="font-semibold text-foreground text-sm block">
                            {client.plan_activo?.name ?? 'Sin plan activo contratado'}
                          </span>
                          <span className="text-muted-foreground text-[11px]">Plan de Internet base</span>
                        </div>
                        <span className="font-bold text-brand-400 font-mono text-sm">
                          ${client.plan_activo ? Number(client.plan_activo.price).toFixed(2) : '0.00'} /mes
                        </span>
                      </div>

                      {/* Servicios Adicionales */}
                      {client.custom_services && client.custom_services.map((cs: any) => (
                        <div key={cs.id} className="flex justify-between py-2.5 items-center">
                          <div>
                            <span className="font-semibold text-foreground text-sm flex items-center gap-2">
                              {cs.name}
                              <span className={`text-[9px] font-bold uppercase px-1.5 py-0.1 rounded border ${
                                cs.recurring
                                  ? 'bg-blue-500/10 border-blue-500/20 text-blue-400'
                                  : 'bg-purple-500/10 border-purple-500/20 text-purple-400'
                              }`}>
                                {cs.recurring ? 'Mensual' : 'Pago Único'}
                              </span>
                            </span>
                            <span className="text-muted-foreground text-[11px]">{cs.description || 'Servicio de valor agregado'}</span>
                          </div>
                          <span className="font-bold text-brand-400 font-mono text-sm">
                            +${Number(cs.price).toFixed(2)} {cs.recurring ? '/mes' : ''}
                          </span>
                        </div>
                      ))}

                      {/* Totales Desglosados */}
                      {client.custom_services && client.custom_services.some((cs: any) => !cs.recurring) ? (
                        <>
                          <div className="flex justify-between py-2 border-t border-border/40 font-semibold text-muted-foreground">
                            <span>Total Mensual Recurrente:</span>
                            <span className="font-mono text-foreground">
                              ${(
                                (client.plan_activo ? Number(client.plan_activo.price) : 0) +
                                (client.custom_services ? client.custom_services.reduce((acc: number, cs: any) => acc + (cs.recurring ? Number(cs.price) : 0), 0) : 0)
                              ).toFixed(2)} /mes
                            </span>
                          </div>
                          <div className="flex justify-between py-2 font-semibold text-purple-400">
                            <span>Cargos Únicos Pendientes:</span>
                            <span className="font-mono text-purple-400">
                              +${(
                                client.custom_services ? client.custom_services.reduce((acc: number, cs: any) => acc + (!cs.recurring ? Number(cs.price) : 0), 0) : 0
                              ).toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between py-3 items-center border-t border-border font-bold">
                            <div>
                              <span className="text-sm text-foreground uppercase tracking-wider block">Monto Próxima Factura</span>
                              <span className="text-[10px] text-muted-foreground font-normal">Suma de mensualidad y cargos únicos pendientes</span>
                            </div>
                            <span className="text-lg font-mono font-black text-brand-400">
                              ${(
                                (client.plan_activo ? Number(client.plan_activo.price) : 0) +
                                (client.custom_services ? client.custom_services.reduce((acc: number, cs: any) => acc + Number(cs.price), 0) : 0)
                              ).toFixed(2)}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex justify-between py-3 items-center border-t border-border font-bold">
                          <div>
                            <span className="text-sm text-foreground uppercase tracking-wider block">Total de Facturación Mensual</span>
                            <span className="text-[10px] text-muted-foreground font-normal">Valor aproximado antes de impuestos adicionales</span>
                          </div>
                          <span className="text-lg font-mono font-black text-brand-400">
                            ${(
                              (client.plan_activo ? Number(client.plan_activo.price) : 0) +
                              (client.custom_services ? client.custom_services.reduce((acc: number, cs: any) => acc + Number(cs.price), 0) : 0)
                            ).toFixed(2)} /mes
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
  )
}
