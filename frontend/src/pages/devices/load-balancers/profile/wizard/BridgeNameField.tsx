import { useState } from 'react'
import { freeBridgeName } from './wizardState'

interface BridgeNameFieldProps {
  value: string
  /** Bridges leídos del equipo; vacío sin conexión. */
  bridges: string[]
  /** Nombres que ya usan las otras LAN. */
  otherBridges: string[]
  onType: (name: string) => void
  onChoose: (name: string) => void
}

const NEW_BRIDGE = ''

/** Lista de los bridges del equipo con opción de crear otro; sin ellos, un campo de texto. */
export function BridgeNameField({ value, bridges, otherBridges, onType, onChoose }: BridgeNameFieldProps) {
  const [typing, setTyping] = useState(false)
  // Mientras se escribe un nombre nuevo no se salta a la lista aunque coincida con uno existente.
  const creating = typing || !bridges.includes(value)
  const input = (
    <input
      aria-label="Nombre del bridge"
      className="input-field font-mono"
      placeholder="Nombre del bridge nuevo"
      value={value}
      onChange={(e) => { setTyping(true); onType(e.target.value) }}
    />
  )

  return (
    <div>
      <span className="block text-sm font-medium text-foreground mb-1.5">Nombre del bridge</span>
      {bridges.length === 0 ? input : (
        <div className="space-y-2">
          <select
            aria-label="Bridges del equipo"
            className="input-field font-mono"
            value={creating ? NEW_BRIDGE : value}
            onChange={(e) => {
              const name = e.target.value
              setTyping(name === NEW_BRIDGE)
              if (name === NEW_BRIDGE) onType(freeBridgeName([...bridges, ...otherBridges]))
              else onChoose(name)
            }}
          >
            {bridges
              .filter((name) => name === value || !otherBridges.includes(name))
              .map((name) => <option key={name} value={name}>{name}</option>)}
            <option value={NEW_BRIDGE}>Bridge nuevo...</option>
          </select>
          {creating && input}
        </div>
      )}
    </div>
  )
}
