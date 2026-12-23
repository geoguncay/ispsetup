function isoDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export interface DatePreset {
  id: string
  label: string
  range: () => [string, string]
}

export const DATE_PRESETS: DatePreset[] = [
  {
    id: 'today',
    label: 'Hoy',
    range: () => {
      const t = isoDate(new Date())
      return [t, t]
    },
  },
  {
    id: '7d',
    label: '7 días',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setDate(end.getDate() - 6)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: '30d',
    label: '30 días',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setDate(end.getDate() - 29)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: 'this_month',
    label: 'Este mes',
    range: () => {
      const now = new Date()
      return [isoDate(new Date(now.getFullYear(), now.getMonth(), 1)), isoDate(now)]
    },
  },
  {
    id: 'last_month',
    label: 'Mes pasado',
    range: () => {
      const now = new Date()
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const end = new Date(now.getFullYear(), now.getMonth(), 0)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: '3m',
    label: '3 meses',
    range: () => {
      const end = new Date()
      const start = new Date()
      start.setMonth(end.getMonth() - 3)
      return [isoDate(start), isoDate(end)]
    },
  },
  {
    id: 'this_year',
    label: 'Este año',
    range: () => {
      const now = new Date()
      return [isoDate(new Date(now.getFullYear(), 0, 1)), isoDate(now)]
    },
  },
]
