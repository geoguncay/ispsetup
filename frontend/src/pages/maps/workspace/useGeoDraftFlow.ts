/**
 * Flujo de borradores de AP y PtP sobre el mapa geográfico (clic para ubicar, alta y edición).
 */
import { useState } from 'react'
import type { GeoTool } from '../geo/GeoMapView'
import type { ApFormValues, PtpFormValues } from '../radio/RadioNodeModals'
import type { useMapSnapshot } from '../hooks/useMapSnapshot'
import type { SnapshotAccessPoint } from '../types'
import { extractApiError } from '../utils/mapHelpers'
export type MapSnapshotQuery = ReturnType<typeof useMapSnapshot>
export type ShowToast = (kind: 'ok' | 'err', text: string) => void

export function useGeoDraftFlow(snap: MapSnapshotQuery, showToast: ShowToast) {
  const [geoTool, setGeoTool] = useState<GeoTool>('select')
  const [draftApPos, setDraftApPos] = useState<{ lat: number; lng: number } | null>(null)
  const [draftStationPos, setDraftStationPos] = useState<{ lat: number; lng: number } | null>(null)
  const [editingAp, setEditingAp] = useState<SnapshotAccessPoint | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  // Flujo de creación de AP / PtP sobre el mapa geográfico
  const cancelDrafts = () => {
    setDraftApPos(null)
    setDraftStationPos(null)
    setModalError(null)
    setGeoTool('select')
  }

  const handleQuickAddAp = (lat: number, lng: number) => {
    setModalError(null)
    setDraftStationPos(null)
    setGeoTool('add-ap')
    setDraftApPos({ lat, lng })
  }

  const handleQuickAddPtp = (lat: number, lng: number) => {
    setModalError(null)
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

  const handleSaveNewAp = (v: ApFormValues) => {
    if (!draftApPos) return
    snap.createAp.mutate(
      {
        name: v.name,
        latitude: draftApPos.lat,
        longitude: draftApPos.lng,
        ip: v.ip,
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        rotation_deg: v.rotation_deg,
        antenna_height_m: v.antenna_height_m,
        connect_to: v.connect_to,
      },
      {
        onSuccess: () => {
          cancelDrafts()
          showToast('ok', `AP "${v.name}" creado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo crear el AP')),
      },
    )
  }

  const handleSaveNewPtp = (v: PtpFormValues) => {
    if (!draftApPos || !draftStationPos) return
    snap.createPtp.mutate(
      {
        ap: { ...v.ap, latitude: draftApPos.lat, longitude: draftApPos.lng },
        station: { ...v.station, latitude: draftStationPos.lat, longitude: draftStationPos.lng },
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        connect_to: v.connect_to,
      },
      {
        onSuccess: () => {
          cancelDrafts()
          showToast('ok', `Enlace PtP "${v.ap.name} ↔ ${v.station.name}" creado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo crear el enlace PtP')),
      },
    )
  }

  const handleSaveEditAp = (v: ApFormValues) => {
    if (!editingAp) return
    snap.updateAp.mutate(
      {
        id: editingAp.id,
        name: v.name,
        ip: v.ip,
        frequency_mhz: v.frequency_mhz,
        channel_width_mhz: v.channel_width_mhz,
        rotation_deg: v.rotation_deg,
        antenna_height_m: v.antenna_height_m,
      },
      {
        onSuccess: () => {
          setEditingAp(null)
          setModalError(null)
          showToast('ok', `AP "${v.name}" actualizado`)
        },
        onError: (err) => setModalError(extractApiError(err, 'No se pudo actualizar el AP')),
      },
    )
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
    modalError,
    setModalError,
    cancelDrafts,
    handleQuickAddAp,
    handleQuickAddPtp,
    handleGeoMapClick,
    handleSaveNewAp,
    handleSaveNewPtp,
    handleSaveEditAp,
  }
}
