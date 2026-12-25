/**
 * Perfil del terreno desde un origen hacia un equipo enlazado (router, AP o cliente).
 * Un selector elige el equipo; solo se consulta la elevación de ese tramo.
 */
import { useState } from 'react'
import { Mountain } from 'lucide-react'
import { TerrainProfileChart, type TerrainEnd } from './TerrainProfileChart'

export interface TerrainTarget extends TerrainEnd {
  id: string
  name: string
  kind: 'router' | 'ap' | 'client'
}

export function TerrainTargetSection({
  origin,
  freqMhz,
  targets,
}: {
  origin: TerrainEnd
  freqMhz: number | null
  targets: TerrainTarget[]
}) {
  const [selectedId] = useState<string>('')
  if (targets.length === 0) return null

  const target = targets.find((t) => t.id === selectedId) ?? targets[0]

  return (
    <div className="rounded-lg border border-border/50 bg-secondary/20 p-3 space-y-2">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
        <Mountain className="h-3.5 w-3.5" /> Perfil del terreno
      </div>
      <TerrainProfileChart key={target.id} a={origin} b={{ lat: target.lat, lng: target.lng, heightM: target.heightM }} freqMhz={freqMhz} />
    </div>
  )
}
