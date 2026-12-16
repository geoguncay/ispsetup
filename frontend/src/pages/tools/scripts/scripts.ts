/**
 * Generadores de scripts RouterOS (.rsc). Usan los mismos formatos que el backend al sincronizar
 * (services/router/queue.py, pppoe.py y router_configuration.py), para que lo generado a mano sea
 * igual a lo que el sistema envía al router.
 *
 * Velocidades en kbps. En colas simples y perfiles PPP el orden es subida/descarga.
 */

export interface SpeedSpec {
  upKbps: number
  downKbps: number
  burst: {
    limitUp: number
    limitDown: number
    thresholdUp: number
    thresholdDown: number
    time: number
  } | null
}

/** Escapa un valor para RouterOS: entre comillas si tiene espacios o caracteres especiales. */
export function q(value: string): string {
  return /^[\w.\-:/@]+$/.test(value) ? value : `"${value.replace(/(["\\$])/g, '\\$1')}"`
}

const k = (kbps: number) => `${Math.round(kbps)}k`

/** Líneas de una lista de texto, sin vacías ni comentarios (#). */
export const lines = (text: string) =>
  text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))

// --- Colas simples --------------------------------------------------------------------------------

export interface SimpleQueueInput {
  speed: SpeedSpec
  /** Una línea por cliente: «IP» o «IP nombre». */
  targets: string
  namePrefix: string
  comment: string
  parent: string
}

export function simpleQueueScript(input: SimpleQueueInput): string {
  const { speed } = input
  const out = ['/queue simple']
  if (input.parent.trim()) {
    out.push(`# Cola padre (si ya existe, RouterOS avisará y se puede ignorar).`)
    out.push(`add name=${q(input.parent.trim())} target=0.0.0.0/0 max-limit=0/0`)
  }
  for (const [i, line] of lines(input.targets).entries()) {
    const [ip, ...rest] = line.split(/[\s,;]+/)
    const name = rest.join(' ') || `${input.namePrefix}${i + 1}`
    const params = [
      `name=${q(name)}`,
      `target=${ip.includes('/') ? ip : `${ip}/32`}`,
      `max-limit=${k(speed.upKbps)}/${k(speed.downKbps)}`,
      'limit-at=0/0',
      'priority=8/8',
    ]
    if (speed.burst) {
      params.push(
        `burst-limit=${k(speed.burst.limitUp)}/${k(speed.burst.limitDown)}`,
        `burst-threshold=${k(speed.burst.thresholdUp)}/${k(speed.burst.thresholdDown)}`,
        `burst-time=${speed.burst.time}s/${speed.burst.time}s`,
      )
    }
    if (input.parent.trim()) params.push(`parent=${q(input.parent.trim())}`)
    if (input.comment.trim()) params.push(`comment=${q(input.comment.trim())}`)
    out.push(`add ${params.join(' ')}`)
  }
  return out.join('\n')
}

// --- PPPoE ----------------------------------------------------------------------------------------

export interface PppoeInput {
  speed: SpeedSpec
  profileName: string
  localAddress: string
  poolName: string
  poolRanges: string
  dns: string
  onlyOne: boolean
  /** Una línea por cliente: «usuario contraseña [ip-fija]». */
  secrets: string
}

/** rate-limit de /ppp profile: rx/tx [burst-rate threshold burst-time]. */
export function pppRateLimit(speed: SpeedSpec): string {
  let rate = `${k(speed.upKbps)}/${k(speed.downKbps)}`
  if (speed.burst) {
    const b = speed.burst
    rate += ` ${k(b.limitUp)}/${k(b.limitDown)} ${k(b.thresholdUp)}/${k(b.thresholdDown)} ${b.time}/${b.time}`
  }
  return rate
}

export function pppoeScript(input: PppoeInput): string {
  const out: string[] = []
  if (input.poolName.trim() && input.poolRanges.trim()) {
    out.push('/ip pool', `add name=${q(input.poolName.trim())} ranges=${input.poolRanges.replace(/\s+/g, '')}`)
  }
  const profile = [
    `name=${q(input.profileName.trim() || 'plan')}`,
    `rate-limit=${q(pppRateLimit(input.speed))}`,
  ]
  if (input.localAddress.trim()) profile.push(`local-address=${input.localAddress.trim()}`)
  if (input.poolName.trim()) profile.push(`remote-address=${q(input.poolName.trim())}`)
  if (input.dns.trim()) profile.push(`dns-server=${input.dns.replace(/\s+/g, '')}`)
  if (input.onlyOne) profile.push('only-one=yes')
  out.push('/ppp profile', `add ${profile.join(' ')}`)

  const secrets = lines(input.secrets)
  if (secrets.length) {
    out.push('/ppp secret')
    for (const line of secrets) {
      const [user, password, ip] = line.split(/[\s,;]+/)
      const params = [`name=${q(user)}`, `password=${q(password ?? '')}`, 'service=pppoe', `profile=${q(input.profileName.trim() || 'plan')}`]
      if (ip) params.push(`remote-address=${ip}`)
      out.push(`add ${params.join(' ')}`)
    }
  }
  return out.join('\n')
}

// --- PCQ por address-list -------------------------------------------------------------------------

export interface PcqInput {
  speed: SpeedSpec
  /** Nombre base: tipos, marcas y colas se llaman <base>_upload / <base>_download. */
  baseName: string
  addressList: string
  /** Una IP o red por línea para cargar en la address-list (opcional). */
  addresses: string
  /** Máximo total de la cola del plan (0 = sin tope). */
  totalUpKbps: number
  totalDownKbps: number
}

export function pcqScript(input: PcqInput): string {
  const base = input.baseName.trim() || 'plan'
  const list = input.addressList.trim() || base
  const total = (kbps: number) => (kbps > 0 ? k(kbps) : '0')
  const out = [
    `# PCQ por address-list: cada IP de «${list}» recibe hasta ${k(input.speed.downKbps)} de descarga y ${k(input.speed.upKbps)} de subida,`,
    `# repartiendo en partes iguales cuando la cola del plan se llena.`,
    '/queue type',
    `add name=${q(`${base}_upload`)} kind=pcq pcq-classifier=src-address pcq-rate=${k(input.speed.upKbps)}`,
    `add name=${q(`${base}_download`)} kind=pcq pcq-classifier=dst-address pcq-rate=${k(input.speed.downKbps)}`,
  ]
  const addresses = lines(input.addresses)
  if (addresses.length) {
    out.push('/ip firewall address-list')
    for (const a of addresses) out.push(`add list=${q(list)} address=${a}`)
  }
  out.push(
    '/ip firewall mangle',
    `add chain=forward src-address-list=${q(list)} action=mark-packet new-packet-mark=${q(`${base}_upload`)} passthrough=no comment=${q(`${base} upload`)}`,
    `add chain=forward dst-address-list=${q(list)} action=mark-packet new-packet-mark=${q(`${base}_download`)} passthrough=no comment=${q(`${base} download`)}`,
    '/queue tree',
    `add name=${q(`${base}_upload`)} parent=global packet-mark=${q(`${base}_upload`)} queue=${q(`${base}_upload`)} max-limit=${total(input.totalUpKbps)}`,
    `add name=${q(`${base}_download`)} parent=global packet-mark=${q(`${base}_download`)} queue=${q(`${base}_download`)} max-limit=${total(input.totalDownKbps)}`,
  )
  return out.join('\n')
}

// --- Suspensión por address-list ------------------------------------------------------------------

export interface SuspensionInput {
  listName: string
  /** Una línea por cliente: «IP [comentario]». */
  addresses: string
  /** Deja pasar DNS para que funcione la página de aviso. */
  allowDns: boolean
  /** IP:puerto de una página de aviso de corte (opcional): redirige HTTP. */
  noticeUrl: string
}

export const SUSPEND_RULE_COMMENT = 'ISPSETUP suspendidos'

export function suspensionScript(input: SuspensionInput): string {
  const list = input.listName.trim() || 'suspendidos'
  const out: string[] = []
  const addresses = lines(input.addresses)
  if (addresses.length) {
    out.push('/ip firewall address-list')
    for (const line of addresses) {
      const [ip, ...rest] = line.split(/[\s,;]+/)
      out.push(`add list=${q(list)} address=${ip}${rest.length ? ` comment=${q(rest.join(' '))}` : ''}`)
    }
  }
  out.push('/ip firewall filter')
  // Primero las excepciones (aviso y DNS), luego el drop.
  const notice = input.noticeUrl.trim()
  const [noticeIp, noticePort] = notice.split(':')
  if (notice) {
    out.push(`add chain=forward src-address-list=${q(list)} dst-address=${noticeIp} action=accept comment=${q(`${SUSPEND_RULE_COMMENT} aviso`)}`)
  }
  if (input.allowDns) {
    out.push(`add chain=forward src-address-list=${q(list)} protocol=udp dst-port=53 action=accept comment=${q(`${SUSPEND_RULE_COMMENT} dns`)}`)
  }
  // Igual que el sistema: drop del tráfico forward de la lista. Va después de las excepciones.
  out.push(`add chain=forward src-address-list=${q(list)} action=drop comment=${q(SUSPEND_RULE_COMMENT)}`)
  out.push('# Estas reglas quedan al final de forward: muévelas al inicio (en este mismo orden),')
  out.push('# antes de las reglas que aceptan tráfico, o no tendrán efecto.')
  if (notice) {
    out.push(
      '/ip firewall nat',
      `add chain=dstnat src-address-list=${q(list)} protocol=tcp dst-port=80 action=dst-nat to-addresses=${noticeIp}${noticePort ? ` to-ports=${noticePort}` : ''} comment=${q(`${SUSPEND_RULE_COMMENT} aviso`)}`,
    )
  }
  return out.join('\n')
}
