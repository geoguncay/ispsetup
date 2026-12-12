import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getCatalogSettings, type PaymentMethodItem } from '@/services/systemSettings'

export const DEFAULT_PAYMENT_METHODS: PaymentMethodItem[] = [
  { value: 'cash', label: 'Efectivo', isSystem: true },
  { value: 'transfer', label: 'Transferencia', isSystem: true },
  { value: 'card', label: 'Tarjeta', isSystem: true },
  { value: 'deposit', label: 'Depósito', isSystem: true },
]

/**
 * Métodos de pago configurados en Ajustes › Facturación › Método de Pago,
 * con fallback a los 4 métodos estándar del sistema.
 */
export function usePaymentMethods() {
  const { data } = useQuery({
    queryKey: ['catalog-settings'],
    queryFn: getCatalogSettings,
    staleTime: 5 * 60 * 1000,
  })

  const methods = useMemo<PaymentMethodItem[]>(() => {
    const raw = data?.payment_methods
    if (Array.isArray(raw) && raw.length > 0) {
      return raw.filter((m) => Boolean(m?.value && m?.label))
    }
    return DEFAULT_PAYMENT_METHODS
  }, [data])

  const labelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of DEFAULT_PAYMENT_METHODS) map.set(m.value.toLowerCase(), m.label)
    for (const m of methods) map.set(m.value.toLowerCase(), m.label)
    return map
  }, [methods])

  const labelFor = (value: string | null | undefined): string => {
    if (!value) return 'Otro'
    return labelMap.get(value.toLowerCase()) ?? value.replace(/_/g, ' ')
  }

  return { methods, labelFor }
}
