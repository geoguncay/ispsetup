/**
 * Constantes y normalizadores de la importación de clientes (sin estado de componente).
 */
import { downloadCsv } from '../csvDownload'
import type { FieldDef } from './types'
export const FIELDS: FieldDef[] = [
  { key: 'apellidos',          label: 'Apellidos',                  required: true, editable: true },
  { key: 'nombres',            label: 'Nombres',                    required: true, editable: true },
  { key: 'cedula',             label: 'Cédula / RUC',               required: true, editable: true },
  { key: 'telefono',           label: 'Teléfono',                   editable: true },
  { key: 'direccion',          label: 'Dirección',                  required: true, editable: true },
  { key: 'email',              label: 'Correo electrónico',         editable: true },
  { key: 'plan',               label: 'Plan de internet' },
  { key: 'tipo',               label: 'Tipo (static / pppoe)' },
  { key: 'ip',                 label: 'IP (estático)',              editable: true },
  { key: 'mac',                label: 'MAC',                        editable: true },
  { key: 'ppp_username',       label: 'Usuario PPPoE',              editable: true },
  { key: 'ppp_password',       label: 'Contraseña PPPoE',           editable: true },
  { key: 'medio',              label: 'Medio (radio / fibra)' },
  { key: 'inicio_facturacion', label: 'Inicio de facturación (AAAA-MM-DD)' },
  { key: 'dia_inicio_periodo', label: 'Día de inicio de período (1-31)' },
]

export const ALIASES: Record<string, string[]> = {
  apellidos: ['apellidos', 'apellido', 'lastname'],
  nombres: ['nombres', 'nombre', 'firstname'],
  cedula: ['cedula', 'ruc', 'identificacion', 'cedula/ruc', 'cedula ruc', 'cedula_ruc'],
  telefono: ['telefono', 'celular', 'movil', 'phone', 'whatsapp'],
  direccion: ['direccion', 'address', 'domicilio'],
  email: ['email', 'correo', 'correo electronico', 'e-mail'],
  plan: ['plan', 'plan de internet', 'servicio'],
  tipo: ['tipo', 'tipo de conexion', 'conexion', 'metodo'],
  ip: ['ip', 'direccion ip', 'ip estatica'],
  mac: ['mac', 'direccion mac'],
  ppp_username: ['ppp_username', 'usuario_ppp', 'usuario ppp', 'usuario pppoe', 'usuario'],
  ppp_password: ['ppp_password', 'contrasena_ppp', 'contrasena ppp', 'clave ppp', 'contrasena pppoe', 'contrasena', 'clave'],
  medio: ['medio', 'medium'],
  inicio_facturacion: ['inicio_facturacion', 'inicio de facturacion', 'billing_start'],
  dia_inicio_periodo: ['dia_inicio_periodo', 'dia de inicio', 'dia de corte', 'dia_corte'],
}

export const STEP_LABELS = ['Subir archivo', 'Revisar', 'Resultado']
export const MAX_ROWS_SHOWN = 200

// ── Utilidades ────────────────────────────────────────────────────────────────

export const normalizeText = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()

export const MEDIUM_ALIASES: Record<string, string> = {
  radio: 'radio', inalambrico: 'radio', wireless: 'radio',
  fiber: 'fiber', fibra: 'fiber', 'fibra optica': 'fiber', ftth: 'fiber',
}
export const normalizeMedium = (v: unknown) => {
  const raw = String(v ?? '').trim()
  return MEDIUM_ALIASES[normalizeText(raw)] ?? (raw ? raw.toLowerCase() : 'unspecified')
}
export const normalizeAccess = (v: unknown, fallback: string) => {
  const t = normalizeText(String(v ?? ''))
  if (['static', 'estatico', 'ip estatica', 'ip'].includes(t)) return 'static'
  if (t === 'pppoe') return 'pppoe'
  return t || fallback
}
// Nombres y apellidos: cada palabra con inicial mayúscula (igual que el backend, que es la autoridad).
export const normalizeName = (v: string) =>
  v.trim().split(/\s+/).join(' ').toLowerCase().replace(/(^|[\s\-'’.])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase())

// Excel suele borrar el cero inicial de cédulas (9 dígitos) y celulares (9 dígitos que empiezan con 9).
export const normalizeCedula = (v: string) => {
  const d = v.replace(/[\s.-]/g, '')
  return /^\d+$/.test(d) && (d.length === 9 || d.length === 12) ? `0${d}` : d
}
export const normalizePhone = (v: string) => {
  const d = v.replace(/[\s.-]/g, '')
  return /^9\d{8}$/.test(d) ? `0${d}` : d
}
export const normalizeMac = (v: string) => {
  const hex = v.replace(/[^0-9a-fA-F]/g, '')
  return hex.length === 12 && /^[0-9a-fA-F:.-]+$/.test(v.trim())
    ? hex.toUpperCase().match(/.{2}/g)!.join(':')
    : v.trim()
}

export function randomCoordNear(lat: number, lng: number, radiusM = 1000) {
  const r = radiusM * Math.sqrt(Math.random())
  const angle = Math.random() * 2 * Math.PI
  return {
    latitude: lat + (r * Math.cos(angle)) / 111300,
    longitude: lng + (r * Math.sin(angle)) / (111300 * Math.cos((lat * Math.PI) / 180)),
  }
}

export const downloadTemplate = () =>
  downloadCsv('plantilla_clientes.csv', [
    ['apellidos', 'nombres', 'cedula', 'telefono', 'direccion', 'email', 'plan', 'tipo', 'medio', 'ip', 'usuario_ppp', 'contraseña_ppp'],
    ['Perez Garcia', 'Juan Andres', '1710034065', '0998887766', 'Av. Amazonas 123 y Colon, Quito', 'juan@example.com', 'Plan Hogar 50Mbps', 'static', 'radio', '192.168.10.50', '', ''],
    ['Lopez Lopez', 'Maria', '1710034065', '0991112233', 'Av. 12 de Octubre, Quito', 'maria@example.com', 'Plan Hogar 50Mbps', 'pppoe', 'fibra', '', 'maria_ppp', 'clave456'],
  ])

export const mappingStorageKey = (headers: string[]) =>
  `isp-import-mapping:v1:${headers.map(normalizeText).sort().join('|')}`

export const isDuplicateError = (e: string) => e.includes('ya está registrad') || e.includes('ya está asignad')

