const strip = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Sugiere un usuario PPPoE "nombre.apellido" con el primer nombre y el primer apellido. */
export function suggestPppoeUsername(firstName: string, lastName: string): string {
  const first = strip((firstName || '').trim().split(/\s+/)[0] ?? '')
  const last = strip((lastName || '').trim().split(/\s+/)[0] ?? '')
  return [first, last].filter(Boolean).join('.')
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Contraseña aleatoria sin caracteres ambiguos (0/O, 1/l/I). */
export function generatePassword(length = 10): string {
  const bytes = new Uint32Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (n) => ALPHABET[n % ALPHABET.length]).join('')
}
