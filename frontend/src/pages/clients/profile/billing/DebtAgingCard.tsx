import { Section } from '../stats/chartKit'
import { SERIES, STATUS } from '../stats/chartTheme'
import { money } from './types'
import type { BillingSummary } from './types'

/**
 * Antigüedad de la deuda: lista de barras con su etiqueta y monto. "Al corriente" usa el color de
 * serie; los tramos vencidos, el rojo de estado con más intensidad cuanto más antigua es la deuda
 * (una sola tonalidad, de claro a oscuro). El monto siempre va escrito: el color nunca es la única pista.
 */
export function DebtAgingCard({ aging, total }: { aging: BillingSummary['aging']; total: number }) {
  const buckets = [
    { key: 'current', label: 'Al corriente', value: aging.current, color: SERIES.primary, opacity: 1 },
    { key: 'd1_30', label: '1–30 días', value: aging.d1_30, color: STATUS.critical, opacity: 0.45 },
    { key: 'd31_60', label: '31–60 días', value: aging.d31_60, color: STATUS.critical, opacity: 0.65 },
    { key: 'd61_90', label: '61–90 días', value: aging.d61_90, color: STATUS.critical, opacity: 0.85 },
    { key: 'd90_plus', label: 'Más de 90 días', value: aging.d90_plus, color: STATUS.critical, opacity: 1 },
  ]
  const max = Math.max(...buckets.map((b) => b.value), 0)

  return (
    <Section title="Antigüedad de la deuda" subtitle="Saldo pendiente según los días transcurridos desde el vencimiento.">
      {total <= 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">Sin saldo pendiente.</p>
      ) : (
        <ul className="space-y-2.5" aria-label="Saldo pendiente por antigüedad">
          {buckets.map((b) => (
            <li key={b.key} className="grid grid-cols-[110px_1fr_80px] items-center gap-3 text-xs">
              <span className="text-muted-foreground">{b.label}</span>
              <span className="h-2.5 rounded bg-secondary/30" title={`${b.label}: ${money(b.value)}`}>
                {b.value > 0 && (
                  <span
                    className="block h-full rounded"
                    style={{ width: `${Math.max((b.value / max) * 100, 2)}%`, background: b.color, opacity: b.opacity }}
                  />
                )}
              </span>
              <span className="text-right font-mono font-semibold text-foreground">{money(b.value)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
