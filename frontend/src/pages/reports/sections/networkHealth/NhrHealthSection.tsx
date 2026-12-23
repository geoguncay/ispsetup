/**
 * Semáforo de salud; cada nivel filtra la lista de afectados.
 */
import { NetworkHealthReport } from '@/pages/reports/shared'
interface NhrHealthSectionProps {
  data: NetworkHealthReport
  healthLevel: string
  updateHealthLevel: (v: string) => void
}

import { LEVEL_STYLES } from '../../networkHealthStyles'

export function NhrHealthSection({ data, healthLevel, updateHealthLevel }: NhrHealthSectionProps) {
  return (
    <>
          {/* Semáforo de salud (clicable para filtrar) */}
          <div className="glass-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Distribución de salud de clientes</h3>
                <p className="text-[11px] text-muted-foreground">
                  Haz clic en un nivel para filtrar la tabla de clientes afectados.
                </p>
              </div>
              {healthLevel && (
                <button
                  type="button"
                  onClick={() => updateHealthLevel('')}
                  className="text-xs text-brand-400 hover:underline"
                >
                  Mostrar todos los niveles
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {data.health_distribution.map((h) => {
                const st = LEVEL_STYLES[h.level] ?? LEVEL_STYLES.unknown
                const clickable = h.level !== 'unknown'
                const selected = healthLevel === h.level
                return (
                  <button
                    key={h.level}
                    type="button"
                    disabled={!clickable}
                    onClick={() => clickable && updateHealthLevel(selected ? '' : h.level)}
                    className={`text-left p-3 rounded-xl border transition-all ${selected
                      ? `${st.border} bg-secondary/50 ring-1 ring-brand-400/50`
                      : 'border-border/50 bg-secondary/15 hover:bg-secondary/30'
                      } ${!clickable ? 'cursor-default opacity-80' : ''}`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-foreground">{h.label}</span>
                      <span className={`font-mono font-semibold ${st.text}`}>{h.share_pct.toFixed(1)}%</span>
                    </div>
                    <div className={`text-lg font-bold font-mono mt-1 ${st.text}`}>
                      {h.count.toLocaleString('es-EC')}
                    </div>
                    <div className="w-full h-1.5 bg-secondary/50 rounded-full overflow-hidden mt-2">
                      <div className={`h-full rounded-full ${st.bar}`} style={{ width: `${Math.min(100, h.share_pct)}%` }} />
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
    </>
  )
}
