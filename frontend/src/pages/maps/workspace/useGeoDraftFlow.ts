/**
 * Flujo de borradores de AP y PtP sobre el mapa geográfico (clic para ubicar, alta y edición).
 */
import { useState } from 'react'
import type { GeoTool } from '../geo/GeoMapView'
import type { useMapSnapshot } from '../hooks/useMapSnapshot'
import type { SnapshotAccessPoint } from '../types'

export type MapSnapshotQuery = ReturnType<typeof useMapSnapshot>
export type ShowToast = (kind: 'ok' | 'err', text: string) => void

export function useGeoDraftFlow() {
  const [geoTool, setGeoTool] = useState<GeoTool>('select')
  const [draftApPos, setDraftApPos] = useState<{ lat: number; lng: number } | null>(null)
  const [draftStationPos, setDraftStationPos] = useState<{ lat: number; lng: number } | null>(null)
  const [editingAp, setEditingAp] = useState<SnapshotAccessPoint | null>(null)

  // Flujo de creación de AP / PtP sobre el mapa geográfico
  const cancelDrafts = () => {
    setDraftApPos(null)
    setDraftStationPos(null)
    setGeoTool('select')
  }

  const handleQuickAddAp = (lat: number, lng: number) => {
    setDraftStationPos(null)
    setGeoTool('add-ap')
    setDraftApPos({ lat, lng })
  }

  const handleQuickAddPtp = (lat: number, lng: number) => {
    setDraftStationPos(null)
    setGeoTool('add-ptp')
    setDraftApPos({ lat, lng })
  }

  const handleGeoMapClick = (lat: number, lng: number) => {
    if (geoTool === 'add-ap') {
      setDraftApPos({ lat, lng })
    } else if (geoTool === 'add-ptp') {
      if (!draftApPos) setDraftApPos({ lat, lng })
      else if (!draftStationPos) setDraftStationPos({ lat, lng })
    }
  }

  return {
    geoTool,
    setGeoTool,
    draftApPos,
    setDraftApPos,
    draftStationPos,
    setDraftStationPos,
    editingAp,
    setEditingAp,
    cancelDrafts,
    handleQuickAddAp,
    handleQuickAddPtp,
    handleGeoMapClick,
  }
}
