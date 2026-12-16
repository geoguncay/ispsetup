/**
 * Cálculos IPv4: subredes (CIDR) y dimensionamiento de CGNAT determinístico.
 * Las direcciones se manejan como enteros sin signo de 32 bits.
 */

export function parseIp(text: string): number | null {
  const parts = text.trim().split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    n = n * 256 + octet
  }
  return n >>> 0
}

export const ipToString = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')

export const prefixToMask = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0)

export function maskToPrefix(mask: number): number | null {
  const inv = ~mask >>> 0
  // Una máscara válida es una serie de unos seguida de ceros: su inverso + 1 es potencia de 2.
  if (((inv + 1) & inv) !== 0) return null
  return 32 - Math.log2(inv + 1)
}

/** Acepta «10.0.0.5/24», «10.0.0.5 255.255.255.0» o «10.0.0.5» (/32). */
export function parseCidr(text: string): { ip: number; prefix: number } | null {
  const [ipText, rest] = text.trim().split(/[\s/]+/, 2)
  const ip = parseIp(ipText ?? '')
  if (ip === null) return null
  if (rest === undefined || rest === '') return { ip, prefix: 32 }
  if (/^\d{1,2}$/.test(rest)) {
    const prefix = Number(rest)
    return prefix <= 32 ? { ip, prefix } : null
  }
  const mask = parseIp(rest)
  const prefix = mask === null ? null : maskToPrefix(mask)
  return prefix === null ? null : { ip, prefix }
}

const inRange = (ip: number, base: string, prefix: number) => {
  const b = parseIp(base)!
  const m = prefixToMask(prefix)
  return ((ip & m) >>> 0) === ((b & m) >>> 0)
}

export function addressType(ip: number): string {
  if (inRange(ip, '10.0.0.0', 8) || inRange(ip, '172.16.0.0', 12) || inRange(ip, '192.168.0.0', 16)) return 'Privada (RFC 1918)'
  if (inRange(ip, '100.64.0.0', 10)) return 'CGNAT (RFC 6598)'
  if (inRange(ip, '127.0.0.0', 8)) return 'Loopback'
  if (inRange(ip, '169.254.0.0', 16)) return 'Link-local (APIPA)'
  if (inRange(ip, '224.0.0.0', 4)) return 'Multicast'
  if (inRange(ip, '240.0.0.0', 4)) return 'Reservada'
  if (inRange(ip, '192.0.2.0', 24) || inRange(ip, '198.51.100.0', 24) || inRange(ip, '203.0.113.0', 24)) return 'Documentación (TEST-NET)'
  return 'Pública'
}

export interface SubnetInfo {
  ip: number
  prefix: number
  network: number
  broadcast: number
  mask: number
  wildcard: number
  size: number
  firstHost: number
  lastHost: number
  usableHosts: number
  type: string
}

export function subnetInfo(ip: number, prefix: number): SubnetInfo {
  const mask = prefixToMask(prefix)
  const network = (ip & mask) >>> 0
  const size = 2 ** (32 - prefix)
  const broadcast = (network + size - 1) >>> 0
  // /31 (enlaces punto a punto, RFC 3021) y /32 no reservan red ni broadcast.
  const pointToPoint = prefix >= 31
  return {
    ip, prefix, network, broadcast, mask,
    wildcard: ~mask >>> 0,
    size,
    firstHost: pointToPoint ? network : network + 1,
    lastHost: pointToPoint ? broadcast : broadcast - 1,
    usableHosts: pointToPoint ? size : size - 2,
    type: addressType(ip),
  }
}

/** Divide una red en subredes de un prefijo mayor. Devuelve como máximo `limit` subredes. */
export function splitSubnets(network: number, prefix: number, newPrefix: number, limit = 256) {
  if (newPrefix < prefix || newPrefix > 32) return { total: 0, subnets: [] as SubnetInfo[] }
  const total = 2 ** (newPrefix - prefix)
  const step = 2 ** (32 - newPrefix)
  const subnets: SubnetInfo[] = []
  for (let i = 0; i < Math.min(total, limit); i++) subnets.push(subnetInfo((network + i * step) >>> 0, newPrefix))
  return { total, subnets }
}

// ---------------------------------------------------------------------------------------------
// CGNAT determinístico
// ---------------------------------------------------------------------------------------------

/** Puertos que se reparten entre clientes: los bajos (0–1023) quedan para el propio router. */
export const PORT_FIRST = 1024
export const PORT_LAST = 65535
export const PORT_POOL = PORT_LAST - PORT_FIRST + 1

export const CLIENTS_PER_IP_OPTIONS = [8, 16, 32, 64, 128, 256, 512, 1024]

export interface CgnatPlan {
  publicNet: SubnetInfo
  privateNet: SubnetInfo
  publicIps: number
  clientsPerIp: number
  portsPerClient: number
  /** Clientes que cubren las IPs públicas. */
  publicCapacity: number
  /** Clientes atendidos: el menor entre la capacidad pública y las IPs del bloque privado. */
  clients: number
  /** Bloque privado (CIDR) que atiende cada IP pública. */
  privatePrefixPerPublic: number
  ruleCount: number
}

export function planCgnat(publicNet: SubnetInfo, privateNet: SubnetInfo, clientsPerIp: number): CgnatPlan {
  // Con un bloque público de /30 o más grande se usan solo los hosts; en /31 y /32, todas.
  const publicIps = publicNet.usableHosts
  const portsPerClient = Math.floor(PORT_POOL / clientsPerIp)
  const publicCapacity = publicIps * clientsPerIp
  const clients = Math.min(publicCapacity, privateNet.size)
  const servedPublics = Math.ceil(clients / clientsPerIp)
  return {
    publicNet, privateNet, publicIps, clientsPerIp, portsPerClient, publicCapacity, clients,
    privatePrefixPerPublic: 32 - Math.log2(clientsPerIp),
    // Por IP pública: 1 salto + 2 reglas (tcp/udp) por cliente + 1 para el resto de protocolos.
    ruleCount: servedPublics * 2 + clients * 2,
  }
}

/** Puertos asignados a un cliente según su posición dentro de su IP pública. */
export function clientPorts(plan: CgnatPlan, index: number): [number, number] {
  const slot = index % plan.clientsPerIp
  const first = PORT_FIRST + slot * plan.portsPerClient
  return [first, first + plan.portsPerClient - 1]
}

/** Busca qué IP pública y puertos usa una IP privada (para atender pedidos de autoridades o soporte). */
export function lookupPrivate(plan: CgnatPlan, privateIp: number) {
  const index = privateIp - plan.privateNet.network
  if (index < 0 || index >= plan.clients) return null
  const publicIp = (plan.publicNet.firstHost + Math.floor(index / plan.clientsPerIp)) >>> 0
  return { publicIp, ports: clientPorts(plan, index) }
}

/** Busca qué IP privada usó una IP pública y un puerto. */
export function lookupPublic(plan: CgnatPlan, publicIp: number, port: number) {
  const publicIndex = publicIp - plan.publicNet.firstHost
  if (publicIndex < 0 || publicIndex >= plan.publicIps) return null
  if (port < PORT_FIRST || port >= PORT_FIRST + plan.portsPerClient * plan.clientsPerIp) return null
  const index = publicIndex * plan.clientsPerIp + Math.floor((port - PORT_FIRST) / plan.portsPerClient)
  if (index >= plan.clients) return null
  return { privateIp: (plan.privateNet.network + index) >>> 0, ports: clientPorts(plan, index) }
}

/** Script RouterOS: una cadena por IP pública, con reglas TCP/UDP por cliente y una general. */
export function cgnatScript(plan: CgnatPlan, chainPrefix = 'cgnat'): string {
  const lines: string[] = [
    `# CGNAT determinístico ${ipToString(plan.privateNet.network)}/${plan.privateNet.prefix} -> ${ipToString(plan.publicNet.network)}/${plan.publicNet.prefix}`,
    `# ${plan.clientsPerIp} clientes por IP pública, ${plan.portsPerClient} puertos por cliente (${PORT_FIRST}-${PORT_LAST}).`,
    `# Ajusta out-interface si hace falta y revisa que no choque con tus reglas de srcnat.`,
    '/ip firewall nat',
  ]
  const blockSize = plan.clientsPerIp
  // Si el bloque privado es más chico que el de una IP pública, el salto cubre solo el bloque privado.
  const jumpPrefix = Math.max(plan.privatePrefixPerPublic, plan.privateNet.prefix)
  for (let p = 0; p * blockSize < plan.clients; p++) {
    const publicIp = ipToString((plan.publicNet.firstHost + p) >>> 0)
    const blockBase = (plan.privateNet.network + p * blockSize) >>> 0
    const chain = `${chainPrefix}-${p + 1}`
    lines.push(`add chain=srcnat action=jump jump-target=${chain} src-address=${ipToString(blockBase)}/${jumpPrefix} comment="${chain} -> ${publicIp}"`)
    for (let c = 0; c < blockSize && p * blockSize + c < plan.clients; c++) {
      const index = p * blockSize + c
      const [from, to] = clientPorts(plan, index)
      const priv = ipToString((plan.privateNet.network + index) >>> 0)
      for (const proto of ['tcp', 'udp']) {
        lines.push(`add chain=${chain} action=src-nat protocol=${proto} src-address=${priv} to-addresses=${publicIp} to-ports=${from}-${to}`)
      }
    }
    lines.push(`add chain=${chain} action=src-nat to-addresses=${publicIp} comment="${chain} otros protocolos (ICMP...)"`)
  }
  return lines.join('\n')
}
