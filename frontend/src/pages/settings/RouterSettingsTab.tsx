import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Loader2, MapPin, Plus, Edit2, Trash2,
} from 'lucide-react'
import api from '@/services/api'
import { SiteFormModal, type SiteItem } from '@/components/SiteFormModal'
import { DeviceList } from './DeviceList'

export function RouterSettingsTab() {
  const queryClient = useQueryClient()

  // ── Sitios ───────────────────────────────────────────────────────────────
  const [confirmDeleteSite, setConfirmDeleteSite] = useState<{ id: string; name: string } | null>(null)
  const [siteModalOpen, setSiteModalOpen] = useState(false)
  const [siteModalSite, setSiteModalSite] = useState<SiteItem | null>(null)

  const { data: sitesList = [], isLoading: loadingSites } = useQuery<SiteItem[]>({
    queryKey: ['sites-list'],
    queryFn: async () => { const { data } = await api.get('/sites'); return data },
  })

  const deleteSiteMutation = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/sites/${id}`) },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sites-list'] }),
  })

  return (
    <div className="space-y-4">

      <DeviceList />

      {/* ── Sección: Sitios ───────────────────────────────────────────── */}
      <div className="glass-card p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
              <MapPin className="w-5 h-5 text-brand-400" />
              Sitios
            </h3>
            <p className="text-muted-foreground text-xs mt-1">
              Sitios disponibles para routers y zona de clientes. Cada sitio puede tener coordenadas GPS.
            </p>
          </div>
          <button
            type="button"
            onClick={() => { setSiteModalSite(null); setSiteModalOpen(true) }}
            className="btn-primary shrink-0"
          >
            <Plus className="w-4 h-4" />
            Agregar sitio
          </button>
        </div>

        {/* Tabla de sitios */}
        {loadingSites ? (
          <div className="flex items-center justify-center py-6 text-muted-foreground text-sm gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando sitios...
          </div>
        ) : sitesList.length > 0 ? (
          <div className="border border-border/60 rounded-xl overflow-hidden bg-background/20">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-secondary/40 border-b border-border/60 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  <th className="px-4 py-3">Nombre</th>
                  <th className="px-4 py-3">Latitud</th>
                  <th className="px-4 py-3">Longitud</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40 text-sm">
                {sitesList.map((site) => (
                  <tr key={site.id} className="hover:bg-secondary/20 transition-colors">
                    <td className="px-4 py-3">
                      <span className="font-semibold text-foreground">{site.name}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-muted-foreground text-xs">
                        {site.latitude != null ? site.latitude.toFixed(6) : <span className="opacity-40">—</span>}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-muted-foreground text-xs">
                        {site.longitude != null ? site.longitude.toFixed(6) : <span className="opacity-40">—</span>}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => { setSiteModalSite(site); setSiteModalOpen(true) }}
                          className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded transition-all cursor-pointer"
                          title="Editar"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSite({ id: site.id, name: site.name })}
                          className="p-1 text-destructive hover:text-red-400 hover:bg-red-500/10 rounded transition-all cursor-pointer"
                          title="Eliminar"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-center py-8 text-muted-foreground text-sm border border-dashed border-border/40 rounded-xl">
            <MapPin className="w-8 h-8 mx-auto mb-2 opacity-30" />
            <p className="font-medium">No hay sitios creados</p>
            <p className="text-xs mt-1">Haz clic en "Agregar sitio" para comenzar.</p>
          </div>
        )}
      </div>

      {/* ── Modal: Crear / Editar Sitio ───────────────────────────────────── */}
      <SiteFormModal
        open={siteModalOpen}
        onClose={() => setSiteModalOpen(false)}
        site={siteModalSite}
      />

      {/* ── Modal: Confirmar eliminación de sitio ─────────────────────────── */}
      {confirmDeleteSite && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="glass-card p-6 w-full max-w-sm mx-4 animate-fade-in space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-destructive/10 text-destructive rounded-lg shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-foreground">¿Eliminar sitio?</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Vas a eliminar el sitio <span className="font-semibold text-foreground">"{confirmDeleteSite.name}"</span>.
                  Los routers asignados a este sitio quedarán sin sitio asignado.
                </p>
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteSite(null)}
                className="btn-secondary flex-1 justify-center"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleteSiteMutation.isPending}
                onClick={() => {
                  deleteSiteMutation.mutate(confirmDeleteSite.id, {
                    onSuccess: () => setConfirmDeleteSite(null),
                  })
                }}
                className="btn-destructive flex-1 justify-center"
              >
                {deleteSiteMutation.isPending ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /> Eliminando...</>
                ) : (
                  <><Trash2 className="w-4 h-4" /> Eliminar</>
                )}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
