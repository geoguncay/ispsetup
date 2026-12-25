/**
 * Alta de AP o PtP desde el mapa: abre el mismo formulario de Dispositivos, encima del mapa,
 * con las coordenadas elegidas en el mapa (extremo A, y extremo B en PtP).
 * La confirmación se muestra dentro de un modal.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { Overlay } from '@/components/ui/Overlay'
import { ApDeviceFormDialog } from '@/pages/devices/access-points/ApDeviceFormDialog'
import { PtpDeviceFormDialog } from '@/pages/devices/access-points/PtpDeviceFormDialog'
import { listAccessPoints } from '@/services/accessPoints'
import { SNAPSHOT_KEY } from '../hooks/useMapSnapshot'

// Por encima del lienzo y el inspector del mapa
const MAP_OVERLAY = 'fixed inset-0 z-[2000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm'

type Loc = { lat: number; lng: number }

interface MapNewDeviceDialogProps {
  kind: 'ap' | 'ptp'
  location: Loc
  stationLocation?: Loc
  onClose: () => void
}

export function MapNewDeviceDialog({ kind, location, stationLocation, onClose }: MapNewDeviceDialogProps) {
  const queryClient = useQueryClient()
  const [confirmation, setConfirmation] = useState<string | null>(null)
  const listQuery = useQuery({
    queryKey: ['access-points'],
    queryFn: () => listAccessPoints(),
  })
  const refreshMap = () => {
    queryClient.invalidateQueries({ queryKey: ['access-points'] })
    queryClient.invalidateQueries({ queryKey: SNAPSHOT_KEY })
  }

  if (confirmation) {
    return (
      <Overlay overlayClassName={MAP_OVERLAY} panelClassName="glass-card w-full max-w-sm p-5 space-y-4 animate-fade-in">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          <p className="text-sm text-foreground">{confirmation}</p>
        </div>
        <div className="flex justify-end">
          <button type="button" className="btn-primary px-4 py-1.5 text-xs" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </Overlay>
    )
  }

  if (kind === 'ptp') {
    return (
      <PtpDeviceFormDialog
        open
        allAps={listQuery.data ?? []}
        initialLocation={location}
        initialStationLocation={stationLocation}
        overlayClassName={MAP_OVERLAY}
        onClose={onClose}
        onSuccess={({ ap, station }) => {
          refreshMap()
          setConfirmation(`Enlace PtP "${ap.name} ↔ ${station.name}" creado`)
        }}
      />
    )
  }
  return (
    <ApDeviceFormDialog
      open
      ap={null}
      allAps={listQuery.data ?? []}
      initialLocation={location}
      overlayClassName={MAP_OVERLAY}
      onClose={onClose}
      onSuccess={(saved) => {
        refreshMap()
        setConfirmation(`AP "${saved.name}" creado`)
      }}
    />
  )
}
