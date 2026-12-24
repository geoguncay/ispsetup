import { useMemo } from 'react'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import type { DateFormat, TimeFormat } from '@/lib/utils'

interface Parts { year: string; month: string; day: string; hour: number; minute: string }

function zonedParts(date: Date, timeZone: string): Parts {
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
  } catch {
    return zonedParts(date, 'UTC')
  }
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]))
  return { year: p.year, month: p.month, day: p.day, hour: Number(p.hour), minute: p.minute }
}

function dateText(p: Parts, format: DateFormat, withYear: boolean) {
  if (format === 'YYYY-MM-DD') return withYear ? `${p.year}-${p.month}-${p.day}` : `${p.month}-${p.day}`
  const dm = format === 'MM/DD/YYYY' ? `${p.month}/${p.day}` : `${p.day}/${p.month}`
  return withYear ? `${dm}/${p.year}` : dm
}

/** Hora en 24 h o 12 h. En ejes (`suffix` false) no se repite a. m./p. m. en cada etiqueta. */
function timeText(p: Parts, format: TimeFormat, suffix = true) {
  if (format === '24H') return `${String(p.hour).padStart(2, '0')}:${p.minute}`
  const h = p.hour % 12 || 12
  if (!suffix) return `${h}:${p.minute}`
  return `${h}:${p.minute} ${p.hour < 12 ? 'a. m.' : 'p. m.'}`
}

/**
 * Formatos de fecha de las series de estadísticas en la zona horaria del sistema (la misma con la
 * que el backend arma los días y el mapa de calor), no en la del navegador.
 *   tick(iso)  etiqueta corta para el eje
 *   label(iso) fecha completa (con hora si la serie es horaria) para tooltips y tablas
 *   dateTime(iso) fecha y hora completas
 */
export function useBucketFormat(timeZone: string, hourly: boolean) {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  return useMemo(() => {
    const parts = (iso: string) => zonedParts(new Date(iso), timeZone)
    const dateTime = (iso: string) => {
      const p = parts(iso)
      return `${dateText(p, dateFormat, true)} ${timeText(p, timeFormat)}`
    }
    return {
      tick: (iso: string) => {
        const p = parts(iso)
        if (!hourly) return dateText(p, dateFormat, false)
        return p.hour === 0 && p.minute === '00' ? dateText(p, dateFormat, false) : timeText(p, timeFormat, false)
      },
      label: (iso: string) => (hourly ? dateTime(iso) : dateText(parts(iso), dateFormat, true)),
      dateTime,
    }
  }, [timeZone, hourly, dateFormat, timeFormat])
}
