/**
 * Presets regionales para el asistente de configuración inicial (SetupPage).
 * Prellenan zona horaria, moneda, formato de fecha/hora e impuesto típico;
 * todos los campos siguen siendo editables por el administrador.
 */

export interface CountryPreset {
  code: string
  name: string
  taxIdLabel: string
  timezone: string
  currencyCode: string
  currencySymbol: string
  dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD'
  timeFormat: '24H' | '12H'
  taxName: string
  taxRate: number
}

export const COUNTRY_PRESETS: CountryPreset[] = [
  {
    code: 'EC',
    name: 'Ecuador',
    taxIdLabel: 'RUC',
    timezone: 'America/Guayaquil',
    currencyCode: 'USD',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 15,
  },
  {
    code: 'CO',
    name: 'Colombia',
    taxIdLabel: 'NIT',
    timezone: 'America/Bogota',
    currencyCode: 'COP',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '12H',
    taxName: 'IVA',
    taxRate: 19,
  },
  {
    code: 'PE',
    name: 'Perú',
    taxIdLabel: 'RUC',
    timezone: 'America/Lima',
    currencyCode: 'PEN',
    currencySymbol: 'S/',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IGV',
    taxRate: 18,
  },
  {
    code: 'MX',
    name: 'México',
    taxIdLabel: 'RFC',
    timezone: 'America/Mexico_City',
    currencyCode: 'MXN',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 16,
  },
  {
    code: 'DO',
    name: 'República Dominicana',
    taxIdLabel: 'RNC',
    timezone: 'America/Santo_Domingo',
    currencyCode: 'DOP',
    currencySymbol: 'RD$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '12H',
    taxName: 'ITBIS',
    taxRate: 18,
  },
  {
    code: 'CL',
    name: 'Chile',
    taxIdLabel: 'RUT',
    timezone: 'America/Santiago',
    currencyCode: 'CLP',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 19,
  },
  {
    code: 'AR',
    name: 'Argentina',
    taxIdLabel: 'CUIT',
    timezone: 'America/Buenos_Aires',
    currencyCode: 'ARS',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 21,
  },
  {
    code: 'BO',
    name: 'Bolivia',
    taxIdLabel: 'NIT',
    timezone: 'America/La_Paz',
    currencyCode: 'BOB',
    currencySymbol: 'Bs',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 13,
  },
  {
    code: 'GT',
    name: 'Guatemala',
    taxIdLabel: 'NIT',
    timezone: 'America/Guatemala',
    currencyCode: 'GTQ',
    currencySymbol: 'Q',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 12,
  },
  {
    code: 'PA',
    name: 'Panamá',
    taxIdLabel: 'RUC',
    timezone: 'America/Panama',
    currencyCode: 'USD',
    currencySymbol: '$',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '12H',
    taxName: 'ITBMS',
    taxRate: 7,
  },
  {
    code: 'HN',
    name: 'Honduras',
    taxIdLabel: 'RTN',
    timezone: 'America/Tegucigalpa',
    currencyCode: 'HNL',
    currencySymbol: 'L',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '12H',
    taxName: 'ISV',
    taxRate: 15,
  },
  {
    code: 'CR',
    name: 'Costa Rica',
    taxIdLabel: 'Cédula jurídica',
    timezone: 'America/Costa_Rica',
    currencyCode: 'CRC',
    currencySymbol: '₡',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 13,
  },
  {
    code: 'ES',
    name: 'España',
    taxIdLabel: 'NIF / CIF',
    timezone: 'Europe/Madrid',
    currencyCode: 'EUR',
    currencySymbol: '€',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24H',
    taxName: 'IVA',
    taxRate: 21,
  },
  {
    code: 'US',
    name: 'Estados Unidos',
    taxIdLabel: 'Tax ID / EIN',
    timezone: 'America/New_York',
    currencyCode: 'USD',
    currencySymbol: '$',
    dateFormat: 'MM/DD/YYYY',
    timeFormat: '12H',
    taxName: 'Tax',
    taxRate: 0,
  },
]

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'America/Guayaquil': 'EC',
  'Pacific/Galapagos': 'EC',
  'America/Bogota': 'CO',
  'America/Lima': 'PE',
  'America/Mexico_City': 'MX',
  'America/Monterrey': 'MX',
  'America/Cancun': 'MX',
  'America/Tijuana': 'MX',
  'America/Santo_Domingo': 'DO',
  'America/Santiago': 'CL',
  'America/Buenos_Aires': 'AR',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/La_Paz': 'BO',
  'America/Guatemala': 'GT',
  'America/Panama': 'PA',
  'America/Tegucigalpa': 'HN',
  'America/Costa_Rica': 'CR',
  'Europe/Madrid': 'ES',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
}

export function findPresetByCode(code: string): CountryPreset | undefined {
  return COUNTRY_PRESETS.find((p) => p.code === code)
}

export function detectPresetByTimezone(tz: string): CountryPreset | undefined {
  const code = TIMEZONE_TO_COUNTRY[tz]
  return code ? findPresetByCode(code) : undefined
}
