/** Catálogo de herramientas: lo usa la página /tools para mostrar las tarjetas. */
import type { ComponentType } from 'react'
import {
  Activity, ArrowLeftRight, Binary, Gauge, GitBranch, Layers, Mountain, Receipt, RadioTower, Scale, Stethoscope, Terminal,
} from 'lucide-react'

export type ToolCategory = 'speed' | 'network' | 'mikrotik'

export const CATEGORY_LABELS: Record<ToolCategory, { label: string; hint: string }> = {
  speed: { label: 'Velocidad y planes', hint: 'Cómo se comportan los planes y cuánto aguanta tu salida.' },
  network: { label: 'Fibra y radio', hint: 'Potencia óptica, enlaces inalámbricos y conversiones.' },
  mikrotik: { label: 'MikroTik y direccionamiento', hint: 'Subredes, CGNAT y comandos de RouterOS.' },
}

export interface ToolEntry {
  to: string
  icon: ComponentType<{ className?: string }>
  title: string
  description: string
  category: ToolCategory
  /** Palabras extra para el buscador. */
  keywords: string
  /** Aún no disponible: se muestra atenuada como «Próximamente». */
  soon?: boolean
}

export const TOOLS: ToolEntry[] = [
  {
    to: '/tools/burst', icon: Gauge, category: 'speed',
    title: 'Simulador de ráfaga',
    description: 'Simula segundo a segundo el burst de una cola MikroTik según el uso del cliente: duración, recuperación y datos de más.',
    keywords: 'burst rafaga threshold rate cola queue plan',
  },
  {
    to: '/tools/speedtest', icon: Activity, category: 'speed',
    title: 'Test de velocidad',
    description: 'Latencia, jitter, descarga y subida entre este equipo y el servidor, comparado con el plan del cliente.',
    keywords: 'speedtest speed test velocidad ping jitter latencia descarga subida medir internet cliente',
  },
  {
    to: '/tools/overbooking', icon: Scale, category: 'speed',
    title: 'Sobreventa',
    description: 'Relación vendido/capacidad, velocidad real de cada plan en hora pico y cuántos clientes más caben.',
    keywords: 'overbooking sobresuscripcion capacidad wan hora pico contencion',
  },
  {
    to: '/tools/splitter', icon: GitBranch, category: 'network',
    title: 'Splitter desbalanceado FTTx',
    description: 'Potencia en cada derivación de una cascada de splitters desbalanceados con su NAP, y auto-ajuste de relaciones.',
    keywords: 'fibra pon gpon epon tap nap potencia optica dbm onu ont olt',
  },
  {
    to: '/tools/ptp', icon: RadioTower, category: 'network',
    title: 'Enlace PtP',
    description: 'Señal recibida, margen por modulación, capacidad estimada y despeje de la zona de Fresnel.',
    keywords: 'radio punto a punto fresnel fspl eirp antena mcs wisp',
  },
  {
    to: '/tools/terrain', icon: Mountain, category: 'network',
    title: 'Perfil de terreno y Fresnel',
    description: 'Terreno real entre dos puntos o un enlace del mapa: línea de vista, zona de Fresnel, punto crítico y altura de antenas.',
    keywords: 'perfil terreno elevacion fresnel linea de vista radio enlace mapa azimut',
  },
  {
    to: '/tools/units', icon: ArrowLeftRight, category: 'network',
    title: 'Convertidor de unidades',
    description: 'dBm ↔ mW, pérdidas en dB, Mbps ↔ MB/s, bits y bytes (decimal y binario), tiempo de descarga y consumo mensual.',
    keywords: 'dbm mw watts mbps megabytes descarga consumo gb bits bytes kb mb tb kib mib gib decimal binario iec capacidad disco',
  },
  {
    to: '/tools/ipv4', icon: Binary, category: 'mikrotik',
    title: 'IPv4 / CGNAT',
    description: 'Subredes y división de bloques. CGNAT determinístico con búsqueda inversa y script para MikroTik.',
    keywords: 'ip subred cidr mascara cgnat nat puertos 100.64',
  },
  {
    to: '/tools/scripts', icon: Terminal, category: 'mikrotik',
    title: 'Scripts MikroTik',
    description: 'Colas simples, perfiles PPPoE, PCQ por plan y suspensión, listos para copiar o descargar como .rsc.',
    keywords: 'routeros rsc queue pppoe pcq suspension address-list firewall',
  },
  {
    to: '/tools/diagnostics', icon: Stethoscope, category: 'mikrotik',
    title: 'Diagnóstico remoto',
    description: 'Ping, traceroute y Torch desde un router gestionado, y dónde aparece la IP de un cliente (ARP, DHCP, PPPoE, cola).',
    keywords: 'ping traceroute torch soporte arp dhcp pppoe cola latencia perdida',
  },
  {
    to: '/tools/pcq', icon: Layers, category: 'speed',
    title: 'Simulador de colas PCQ',
    description: 'Cómo se reparte una cola padre entre planes y clientes activos: limit-at, max-limit, prioridad y pcq-rate.',
    keywords: 'pcq colas compartidas parent queue tree htb limit-at max-limit prioridad hora pico',
  },
  {
    to: '/tools/proration', icon: Receipt, category: 'speed',
    title: 'Prorrateo y cambio de plan',
    description: 'El cálculo que hará el sistema al cambiar de plan a mitad de periodo o al dar de alta un cliente, para explicarlo antes.',
    keywords: 'prorrateo factura cambio de plan cobro alta primera factura credito ajuste',
  },
]
