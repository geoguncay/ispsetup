/**
 * Cabecera del perfil del AP con acciones (volver, web, consultar SNMP, editar).
 */
import { Dispatch, SetStateAction } from 'react'
import { NavigateFunction } from 'react-router-dom'
import { ArrowLeft, Edit2, ExternalLink, MapPin, RefreshCw } from 'lucide-react'
import { apWebUrl, type AccessPointDeviceDetail } from '@/services/accessPoints'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import type { PollMutation } from '../apProfileTypes'
interface ApProfileHeaderSectionProps {
  ap: AccessPointDeviceDetail
  navigate: NavigateFunction
  hasCoords: boolean
  pollMutation: PollMutation
  setEditOpen: Dispatch<SetStateAction<boolean>>
  webUrl: ReturnType<typeof apWebUrl>
}

export function ApProfileHeaderSection({ ap, navigate, hasCoords, pollMutation, setEditOpen, webUrl }: ApProfileHeaderSectionProps) {
  return (
    <>
      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/access-points')}
            className="w-10 h-10 rounded-lg bg-secondary/50 border border-border flex items-center justify-center hover:bg-secondary transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5 text-foreground" />
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-foreground">{ap.name}</h1>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${ap.link_mode === 'ptp'
                  ? ap.role === 'station'
                    ? 'bg-teal-500/10 text-teal-400 border-teal-500/25'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                  : 'bg-orange-500/10 text-orange-400 border-orange-500/25'
                  }`}
              >
                {ap.link_mode === 'ptp' ? (ap.role === 'station' ? 'PtP · Estación' : 'PtP · AP') : 'PtMP'}
              </span>
              <RouterStatusBadge status={ap.status ?? 'unknown'} />
              {!ap.active && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-secondary text-muted-foreground border border-border">
                  Desactivado
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {[ap.ip, ap.site_name, ap.model].filter(Boolean).join(' · ') || 'Sin detalles adicionales'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {webUrl && (
            <a
              href={webUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary"
              title={`Abrir interfaz web (${webUrl})`}
            >
              <ExternalLink className="w-4 h-4" />
              Abrir web
            </a>
          )}
          {ap.ip && (
            <button
              type="button"
              disabled={pollMutation.isPending}
              onClick={() => pollMutation.mutate()}
              className="btn-secondary cursor-pointer"
              title="Leer estado y métricas por SNMP ahora"
            >
              <RefreshCw className={`w-4 h-4 ${pollMutation.isPending ? 'animate-spin' : ''}`} />
              {pollMutation.isPending ? 'Consultando...' : 'Consultar SNMP'}
            </button>
          )}
          {hasCoords && (
            <button
              type="button"
              onClick={() => navigate('/maps/radio')}
              className="btn-secondary cursor-pointer"
            >
              <MapPin className="w-4 h-4" />
              Mapa
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="btn-primary cursor-pointer"
          >
            <Edit2 className="w-4 h-4" />
            Editar
          </button>
        </div>
      </div>
    </>
  )
}
