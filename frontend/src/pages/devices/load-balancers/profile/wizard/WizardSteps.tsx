/** Secciones del asistente "Balancear": equipo, WAN, LAN, balanceo y rutas. */
import type { ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import {
  MAX_LANS, MAX_WEIGHT_SUM, emptyWan, newLan, physicalPorts, portOptions, portsTakenForLan, weightsFromSpeeds,
  type DeviceState, type LanForm, type WanForm, type WizardForm,
} from './wizardState'
import { MultiPortSelect } from './MultiPortSelect'
import { BridgeNameField } from './BridgeNameField'

interface StepProps {
  form: WizardForm
  device: DeviceState
  update: (changes: Partial<WizardForm>) => void
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-foreground mb-1.5">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground mt-1">{hint}</span>}
    </label>
  )
}

function Choice<T extends string>({ value, options, onChange }: {
  value: T
  options: Array<{ value: T; title: string; description?: string }>
  onChange: (value: T) => void
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`text-left p-3 rounded-lg border transition-colors ${value === option.value ? 'border-brand-500 bg-brand-500/10' : 'border-border/40 hover:border-border'}`}
        >
          <p className="text-sm font-semibold text-foreground">{option.title}</p>
          {option.description && <p className="text-xs text-muted-foreground mt-1">{option.description}</p>}
        </button>
      ))}
    </div>
  )
}

export function DeviceSection({ device }: { device: DeviceState }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <Field label="Versión RouterOS">
        <input className="input-field font-mono opacity-70 cursor-not-allowed" value={device.ros_version ?? 'No disponible'} readOnly />
      </Field>
      <Field label="Modelo">
        <input className="input-field opacity-70 cursor-not-allowed" value={device.board_name ?? '—'} readOnly />
      </Field>
      <Field label="Interfaz de administración">
        <input
          className="input-field font-mono opacity-70 cursor-not-allowed"
          value={
            device.management_interface
              ? `${device.management_interface}${device.management_is_vpn ? ' (VPN)' : ''}`
              : '—'
          }
          readOnly
        />
      </Field>
    </div>
  )
}

export function WanSection({ form, device, update }: StepProps) {
  const ports = physicalPorts(device)
  const setWan = (index: number, changes: Partial<WanForm>) =>
    update({ wans: form.wans.map((w, i) => (i === index ? { ...w, ...changes } : w)) })
  const allWithSpeed = form.wans.every((w) => Number.isInteger(Number(w.speed)) && Number(w.speed) > 0)
  const weights = allWithSpeed
    ? weightsFromSpeeds(form.wans.map((w) => Number(w.speed)))
    : form.wans.map((w) => Math.max(1, Number(w.weight) || 1))
  const totalWeight = weights.reduce((a, b) => a + b, 0)

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4">
      {form.wans.map((wan, index) => (
        <fieldset key={index} className="min-w-0 rounded-lg border border-border/50 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <legend className="text-sm font-semibold text-brand-400">Proveedor {index + 1}</legend>
            {form.wans.length > 2 && (
              <button
                type="button"
                title="Quitar proveedor"
                onClick={() => update({ wans: form.wans.filter((_, i) => i !== index) })}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <Field label="Nombre">
              <input className="input-field" maxLength={60} placeholder="Fibra, radio enlace..." value={wan.name} onChange={(e) => setWan(index, { name: e.target.value })} />
            </Field>
            <Field label="Interfaz *">
              <select className="input-field font-mono" value={wan.interface} onChange={(e) => setWan(index, { interface: e.target.value })}>
                <option value="">Seleccionar...</option>
                {portOptions(
                  ports,
                  [wan.interface],
                  [...form.wans.filter((_, i) => i !== index).map((w) => w.interface), ...form.lans.flatMap((l) => l.interfaces)],
                ).map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </Field>
            <Field label="Tipo de IP">
              <select className="input-field" value={wan.mode} onChange={(e) => setWan(index, { mode: e.target.value as WanForm['mode'] })}>
                <option value="static">IP fija</option>
                <option value="dhcp">IP dinámica (DHCP)</option>
              </select>
            </Field>
            <Field label="Velocidad (Mbps)">
              <input className="input-field" type="number" min={1} value={wan.speed} onChange={(e) => setWan(index, { speed: e.target.value })} />
            </Field>
            {wan.mode === 'static' && (
              <>
                <Field label="IP / máscara" hint="Vacío: se conserva la que tenga el equipo.">
                  <input className="input-field font-mono" placeholder="200.1.1.2/30" value={wan.address} onChange={(e) => setWan(index, { address: e.target.value })} />
                </Field>
                <Field label="Gateway *">
                  <input className="input-field font-mono" placeholder="200.1.1.1" value={wan.gateway} onChange={(e) => setWan(index, { gateway: e.target.value })} />
                </Field>
              </>
            )}
            <Field
              label="Peso (PCC)"
              hint={`Escala 1–${MAX_WEIGHT_SUM} · ~${Math.round((weights[index] / totalWeight) * 100)}% del tráfico`}
            >
              <input
                className={`input-field ${allWithSpeed ? 'opacity-70 cursor-not-allowed' : ''}`}
                type="number"
                min={1}
                max={MAX_WEIGHT_SUM}
                readOnly={allWithSpeed}
                value={allWithSpeed ? weights[index] : wan.weight}
                onChange={(e) => setWan(index, { weight: e.target.value })}
              />
            </Field>
            <Field label="Prioridad (Failover)" hint="0 = principal">
              <input className="input-field" type="number" min={0} max={100} value={wan.priority} onChange={(e) => setWan(index, { priority: e.target.value })} />
            </Field>
          </div>
        </fieldset>
      ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {allWithSpeed ? 'Los pesos se calculan a partir de las velocidades.' : 'Indica la velocidad de todos los proveedores para calcular los pesos automáticamente.'}
        {' '}Suma actual: {totalWeight} de {MAX_WEIGHT_SUM}.
      </p>
      {totalWeight > MAX_WEIGHT_SUM && <p className="text-xs text-destructive">La suma de los pesos supera el máximo permitido.</p>}
      {form.wans.length < 8 && (
        <button type="button" onClick={() => update({ wans: [...form.wans, emptyWan(form.wans.length)] })} className="btn-secondary text-xs py-1.5 px-3">
          <Plus className="w-3.5 h-3.5" /> Agregar proveedor
        </button>
      )}
    </div>
  )
}

export function LanSection({ form, device, update }: StepProps) {
  const ports = physicalPorts(device)
  const setLan = (index: number, changes: Partial<LanForm>) =>
    update({ lans: form.lans.map((l, i) => (i === index ? { ...l, ...changes } : l)) })

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Servidores DNS del router *" hint="Separados por coma. Es un ajuste único para todo el equipo.">
          <input className="input-field font-mono" value={form.dns} onChange={(e) => update({ dns: e.target.value })} />
        </Field>
      </div>

      <div className={`grid grid-cols-1 gap-4 ${form.lans.length > 1 ? 'lg:grid-cols-2' : ''}`}>
        {form.lans.map((lan, index) => (
          <LanCard
            key={lan.id}
            lan={lan}
            index={index}
            total={form.lans.length}
            available={portOptions(ports, lan.interfaces, portsTakenForLan(form, index))}
            device={device}
            takenPorts={portsTakenForLan(form, index)}
            otherBridges={form.lans.filter((_, i) => i !== index).map((l) => l.bridgeName)}
            onChange={(changes) => setLan(index, changes)}
            onRemove={() => update({ lans: form.lans.filter((_, i) => i !== index) })}
          />
        ))}
      </div>

      {form.lans.length < MAX_LANS && (
        <button type="button" onClick={() => update({ lans: [...form.lans, newLan(form.lans, device.bridges)] })} className="btn-secondary text-xs py-1.5 px-3">
          <Plus className="w-3.5 h-3.5" /> Agregar LAN
        </button>
      )}
    </div>
  )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function LanCard({ lan, index, total, available, device, takenPorts, otherBridges, onChange, onRemove }: {
  lan: LanForm
  index: number
  total: number
  available: string[]
  device: DeviceState
  takenPorts: string[]
  otherBridges: string[]
  onChange: (changes: Partial<LanForm>) => void
  onRemove: () => void
}) {
  /** Al elegir un bridge del equipo se cargan sus puertos actuales (una LAN con VLAN conserva los suyos). */
  const chooseBridge = (bridgeName: string) => {
    const members = device.bridge_ports
      .filter((p) => p.bridge === bridgeName && !takenPorts.includes(p.interface))
      .map((p) => p.interface)
    onChange(!lan.vlanId.trim() && members.length ? { bridgeName, interfaces: members } : { bridgeName })
  }

  const hasLimits = !!(lan.downLimit || lan.upLimit || lan.clientDownLimit || lan.clientUpLimit)

  return (
    <fieldset className="min-w-0 rounded-lg border border-border/50 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <legend className="text-sm font-semibold text-brand-400">LAN {index + 1}</legend>
        {total > 1 && (
          <button type="button" title="Quitar LAN" onClick={onRemove} className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10">
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <Field label="Nombre (opcional)">
          <input className="input-field" maxLength={60} placeholder="Oficina, invitados..." value={lan.name} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label="VLAN (opcional)" hint={lan.vlanId ? 'Sale etiquetada por los puertos elegidos.' : 'Vacío: sin etiqueta.'}>
          <input className="input-field" type="number" min={1} max={4094} value={lan.vlanId} onChange={(e) => onChange({ vlanId: e.target.value })} />
        </Field>
        <BridgeNameField
          value={lan.bridgeName}
          bridges={device.bridges}
          otherBridges={otherBridges}
          onType={(bridgeName) => onChange({ bridgeName })}
          onChoose={chooseBridge}
        />
        <MultiPortSelect
          label="Puertos del bridge *"
          options={available}
          selected={lan.interfaces}
          onChange={(interfaces) => onChange({ interfaces })}
        />
        <Field label="IP del equipo en la LAN *">
          <input className="input-field font-mono" placeholder="192.168.88.1/24" value={lan.address} onChange={(e) => onChange({ address: e.target.value })} />
        </Field>
      </div>

      <Check label="Crear servidor DHCP para la LAN" checked={lan.dhcpEnabled} onChange={(dhcpEnabled) => onChange({ dhcpEnabled })} />

      {lan.dhcpEnabled && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_6rem] gap-3">
            <Field label="Rango: desde">
              <input className="input-field font-mono" value={lan.rangeStart} onChange={(e) => onChange({ rangeStart: e.target.value })} />
            </Field>
            <Field label="Rango: hasta">
              <input className="input-field font-mono" value={lan.rangeEnd} onChange={(e) => onChange({ rangeEnd: e.target.value })} />
            </Field>
            <Field label="Horas">
              <input className="input-field" type="number" min={1} max={720} value={lan.leaseHours} onChange={(e) => onChange({ leaseHours: e.target.value })} />
            </Field>
          </div>
          <Field label="DNS de los clientes" hint="Vacío: usan el router. O escribe servidores propios, separados por coma.">
            <input className="input-field font-mono" placeholder="El router" value={lan.clientDns} onChange={(e) => onChange({ clientDns: e.target.value })} />
          </Field>
        </>
      )}

      {total > 1 && (
        <Check label="Aislar de las otras LAN" checked={lan.isolated} onChange={(isolated) => onChange({ isolated })} />
      )}

      <details open={hasLimits || undefined} className="rounded-lg border border-border/40 px-3 py-2">
        <summary className="cursor-pointer text-sm text-foreground">Límites de velocidad (Mbps)</summary>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
          {([
            ['downLimit', 'Descarga de toda la LAN'],
            ['upLimit', 'Subida de toda la LAN'],
            ['clientDownLimit', 'Descarga por cliente'],
            ['clientUpLimit', 'Subida por cliente'],
          ] as const).map(([key, label]) => (
            <Field key={key} label={label}>
              <input className="input-field" type="number" min={1} placeholder="Sin límite" value={lan[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
            </Field>
          ))}
        </div>
      </details>
    </fieldset>
  )
}

export function BalancingSection({ form, update }: StepProps) {
  return (
    <div className="space-y-5">
      <div>
        <span className="block text-sm font-medium text-foreground mb-1.5">Algoritmo</span>
        <Choice
          value={form.algorithm}
          onChange={(algorithm) => update({ algorithm })}
          options={[
            { value: 'pcc', title: 'PCC', description: 'Reparte el tráfico entre todos los enlaces, manteniendo cada sesión en el mismo.' },
            { value: 'failover', title: 'Failover', description: 'Un enlace principal y el resto de respaldo.' },
          ]}
        />
      </div>
      {form.algorithm === 'pcc' && (
        <div>
          <span className="block text-sm font-medium text-foreground mb-1.5">Clasificador PCC</span>
          <Choice
            value={form.classifier}
            onChange={(classifier) => update({ classifier })}
            options={[
              { value: 'both-addresses-and-ports', title: 'both-addresses-and-ports', description: 'Muchos usuarios y conexiones simultáneas.' },
              { value: 'both-addresses', title: 'both-addresses', description: 'Más estable para bancos y juegos.' },
            ]}
          />
        </div>
      )}
      <Field label="Intervalo de comprobación de failover (segundos)" hint="Entre 5 y 300. Se comprueba cada enlace con Netwatch.">
        <input className="input-field" type="number" min={5} max={300} value={form.failoverInterval} onChange={(e) => update({ failoverInterval: e.target.value })} />
      </Field>
    </div>
  )
}

export function RoutesSection({ form, update }: StepProps) {
  const setRoute = (index: number, changes: Partial<WizardForm['routes'][number]>) =>
    update({ routes: form.routes.map((r, i) => (i === index ? { ...r, ...changes } : r)) })

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Opcional: redes que están detrás de otro MikroTik, sin doble NAT. Ese equipo necesita su ruta de regreso; la vista previa la muestra.
      </p>
      {form.routes.map((route, index) => (
        <div key={index} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-40">
            <Field label="Red de destino">
              <input className="input-field font-mono" placeholder="10.20.0.0/24" value={route.destination} onChange={(e) => setRoute(index, { destination: e.target.value })} />
            </Field>
          </div>
          <div className="flex-1 min-w-40">
            <Field label="IP del otro MikroTik">
              <input className="input-field font-mono" placeholder="192.168.88.2" value={route.gateway} onChange={(e) => setRoute(index, { gateway: e.target.value })} />
            </Field>
          </div>
          <button
            type="button"
            title="Quitar ruta"
            onClick={() => update({ routes: form.routes.filter((_, i) => i !== index) })}
            className="p-2.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => update({ routes: [...form.routes, { destination: '', gateway: '' }] })} className="btn-secondary text-xs py-1.5 px-3">
        <Plus className="w-3.5 h-3.5" /> Agregar ruta
      </button>
    </div>
  )
}
