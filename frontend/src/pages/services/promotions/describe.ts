/** Texto corto de una promoción: "50 % de descuento por 3 meses". */
import { money } from '../format'

export type DiscountType = 'percent' | 'fixed_amount' | 'fixed_price' | 'free_months'

export function describeDiscount(p: { discount_type: DiscountType; value: number | null; duration_months: number | null }): string {
  const months = p.duration_months
  const span = months ? ` por ${months} ${months === 1 ? 'mes' : 'meses'}` : ' permanente'
  switch (p.discount_type) {
    case 'percent': return `${Number(p.value)} % de descuento${span}`
    case 'fixed_amount': return `−${money(p.value)}${span}`
    case 'fixed_price': return `Precio de ${money(p.value)}${span}`
    case 'free_months': return `${months} ${months === 1 ? 'mes gratis' : 'meses gratis'}`
  }
}
