import { apiDetail } from '@/lib/apiError'
import { useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { FileText, Download, Trash2, UploadCloud, Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { formatVolume } from '@/lib/traffic'
import type { AddToast } from '../types'

interface ClientDocument {
  id: string
  filename: string
  content_type: string
  size_bytes: number
  uploaded_by_name: string | null
  created_at: string
}

// Debe coincidir con DOCUMENT_TYPES del backend.
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx,.txt'

interface DocumentsTabProps {
  clientId: string | undefined
  addToast: AddToast
}

/** Documentos del cliente (contratos, copias de cédula, croquis…), guardados en el almacén privado del servidor. */
export function DocumentsTab({ clientId: id, addToast }: DocumentsTabProps) {
  const dateFormat = useDateFormat()
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const { data: documents = [], isLoading } = useQuery<ClientDocument[]>({
    queryKey: ['client-documents', id],
    queryFn: async () => (await api.get(`/clients/${id}/documents`)).data,
  })

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['client-documents', id] })
    // La subida y el borrado quedan en la auditoría del cliente, que alimenta el Historial.
    queryClient.invalidateQueries({ queryKey: ['client-audit', id] })
  }

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return (await api.post(`/clients/${id}/documents`, form, { headers: { 'Content-Type': 'multipart/form-data' } })).data
    },
    onSuccess: (doc: ClientDocument) => {
      refresh()
      addToast(`Documento "${doc.filename}" subido correctamente.`, 'success')
    },
    onError: (err: unknown) => {
      addToast(apiDetail(err) || 'No se pudo subir el documento', 'error')
    },
    onSettled: () => {
      if (inputRef.current) inputRef.current.value = ''
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (docId: string) => {
      await api.delete(`/clients/${id}/documents/${docId}`)
    },
    onSuccess: () => {
      setConfirmDeleteId(null)
      refresh()
      addToast('Documento eliminado.', 'success')
    },
    onError: (err: unknown) => {
      setConfirmDeleteId(null)
      addToast(apiDetail(err) || 'No se pudo eliminar el documento', 'error')
    },
  })

  // La descarga pide el archivo con el token de sesión y lo entrega como blob.
  const download = async (doc: ClientDocument) => {
    setDownloadingId(doc.id)
    try {
      const response = await api.get(`/clients/${id}/documents/${doc.id}/download`, { responseType: 'blob' })
      const url = window.URL.createObjectURL(new Blob([response.data], { type: doc.content_type }))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', doc.filename)
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch {
      addToast('No se pudo descargar el documento', 'error')
    } finally {
      setDownloadingId(null)
    }
  }

  return (
    <div className="space-y-4 font-sans">
      <div className="flex items-center justify-between border-b border-border/40 pb-3">
        <h3 className="text-xs font-semibold text-brand-400 uppercase tracking-wider">Documentos del Cliente</h3>
        <div>
          <input
            ref={inputRef}
            type="file"
            id="client-document-upload"
            className="hidden"
            accept={ACCEPT}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) uploadMutation.mutate(file)
            }}
          />
          <label
            htmlFor="client-document-upload"
            className={`btn-primary text-xs py-1.5 px-3 h-auto cursor-pointer flex items-center gap-1.5 ${uploadMutation.isPending ? 'pointer-events-none opacity-70' : ''}`}
          >
            {uploadMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
            {uploadMutation.isPending ? 'Subiendo...' : 'Subir Documento'}
          </label>
        </div>
      </div>

      {isLoading ? (
        <div className="text-center py-6 text-xs text-muted-foreground flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" /> Cargando documentos...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {documents.map((doc) => (
            <div
              key={doc.id}
              className="glass-card p-4 flex items-center justify-between border border-border/40 hover:border-brand-500/20 transition-all duration-200"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 shrink-0 bg-brand-900/30 rounded-lg flex items-center justify-center border border-brand-800/50">
                  <FileText className="w-5 h-5 text-brand-400" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground truncate" title={doc.filename}>{doc.filename}</p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {formatVolume(doc.size_bytes)} • {formatDate(doc.created_at, dateFormat)}
                    {doc.uploaded_by_name ? ` • ${doc.uploaded_by_name}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => download(doc)}
                  disabled={downloadingId === doc.id}
                  className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  title="Descargar archivo"
                >
                  {downloadingId === doc.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                </button>
                {confirmDeleteId === doc.id ? (
                  <span className="flex items-center gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(doc.id)}
                      disabled={deleteMutation.isPending}
                      className="px-2 py-1 rounded bg-rose-500/15 text-rose-400 border border-rose-500/25 font-semibold disabled:opacity-50"
                    >
                      Eliminar
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2 py-1 rounded text-muted-foreground hover:text-foreground"
                    >
                      Cancelar
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(doc.id)}
                    className="p-1.5 rounded hover:bg-rose-500/10 text-muted-foreground hover:text-rose-400 transition-colors"
                    title="Eliminar archivo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))}

          {documents.length === 0 && (
            <div className="col-span-full py-12 text-center border border-dashed border-border rounded-lg">
              <FileText className="w-12 h-12 mx-auto text-muted-foreground/45 mb-3" />
              <p className="text-sm font-medium text-foreground">No hay documentos cargados</p>
              <p className="text-xs text-muted-foreground mt-1">
                Sube contratos, copias de cédula u otros archivos (PDF, imagen, Office o texto; máximo 10 MB).
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
