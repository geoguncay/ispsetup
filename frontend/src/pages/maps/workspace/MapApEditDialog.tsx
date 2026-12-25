/**
 * Edición de un AP, PtMP o PtP desde el inspector del mapa: abre el mismo formulario de Dispositivos,
 * encima del mapa y sin cambiar de página.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApDeviceFormDialog } from '@/pages/devices/access-points/ApDeviceFormDialog'
import { getAccessPoint, listAccessPoints } from '@/services/accessPoints'
import { SNAPSHOT_KEY } from '../hooks/useMapSnapshot'

// Por encima del lienzo y el inspector del mapa
const MAP_OVERLAY = 'fixed inset-0 z-[2000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm'

interface MapApEditDialogProps {
  apId: string
  onClose: () => void
  onDelete: () => void
}

export function MapApEditDialog({ apId, onClose, onDelete }: MapApEditDialogProps) {
  const queryClient = useQueryClient()
  const apQuery = useQuery({
    queryKey: ['access-point', apId],
    queryFn: () => getAccessPoint(apId),
  })
  const listQuery = useQuery({
    queryKey: ['access-points'],
    queryFn: () => listAccessPoints(),
  })
  if (!apQuery.data) return null

  return (
    <ApDeviceFormDialog
      open
      ap={apQuery.data}
      allAps={listQuery.data ?? []}
      canDelete
      onDelete={onDelete}
      overlayClassName={MAP_OVERLAY}
      onClose={onClose}
      onSuccess={() => {
        queryClient.invalidateQueries({ queryKey: ['access-point'] })
        queryClient.invalidateQueries({ queryKey: ['access-points'] })
        queryClient.invalidateQueries({ queryKey: SNAPSHOT_KEY })
        onClose()
      }}
    />
  )
}
