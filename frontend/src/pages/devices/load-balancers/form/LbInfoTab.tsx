/**
 * Pestaña Información: datos del balanceador, sitio y ubicación en el mapa.
 */
import { X, Loader2, MapPin, Shuffle, Plus } from 'lucide-react'
import { MapContainer, TileLayer, Marker } from 'react-leaflet'
import { MapCenterSync, MapClickHandler } from '@/components/maps/MapPointPicker'
import { createMarkerIcon } from '@/components/maps/mapDefaults'
import type { LoadBalancerFormData } from './loadBalancerSchema'
import type { LbFormApi, Site } from './types'
import 'leaflet/dist/leaflet.css'
// Marcador ámbar para balanceadores (distinto del violeta de los routers)
const customMarkerIcon = createMarkerIcon('f59e0b')

interface LbInfoTabProps {
  form: LbFormApi
  sites: Site[]
  latVal: LoadBalancerFormData['latitude']
  lngVal: LoadBalancerFormData['longitude']
  mapCenter: [number, number]
  mapFlyTarget: [number, number] | null
  siteSelectorValue: string
  setSiteSelectorValue: (value: string) => void
  siteMode: 'normal' | 'create'
  setSiteMode: (mode: 'normal' | 'create') => void
  siteInput: string
  setSiteInput: (value: string) => void
  siteInputLat: string
  setSiteInputLat: (value: string) => void
  siteInputLng: string
  setSiteInputLng: (value: string) => void
  siteError: string | null
  setSiteError: (value: string | null) => void
  handleSiteSelectChange: (value: string) => void
  handleCreateSite: () => void
  handleGetLocation: () => void
  createSiteMutation: { isPending: boolean }
}

export function LbInfoTab({ form, sites, latVal, lngVal, mapCenter, mapFlyTarget, siteSelectorValue, setSiteSelectorValue, siteMode, setSiteMode, siteInput, setSiteInput, siteInputLat, setSiteInputLat, siteInputLng, setSiteInputLng, siteError, setSiteError, handleSiteSelectChange, handleCreateSite, handleGetLocation, createSiteMutation }: LbInfoTabProps) {
  const { register, setValue, errors } = form
  return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
        {/* Columna Izquierda: Formulario */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
            <Shuffle className="w-4 h-4" /> Especificaciones del Balanceador
          </div>

          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">
              Nombre del balanceador *
            </label>
            <input
              id="load-balancer-name"
              type="text"
              placeholder="Balanceador Matriz"
              {...register('name')}
              className="input-field"
            />
            {errors.name && <p className="text-xs text-destructive mt-1">{errors.name.message}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">
              Modelo hardware
            </label>
            <input
              id="load-balancer-model"
              type="text"
              placeholder="RB5009, CCR2004-1G-12S+2XS, etc."
              {...register('hw_model')}
              className="input-field"
            />
          </div>
          {/* Sitio / Ubicación */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5 flex items-center gap-1.5">
              Sitio / Ubicación
            </label>
            <div className="flex gap-2">
              <select
                id="load-balancer-site"
                aria-label="Sitio o ubicación del balanceador"
                title="Sitio o ubicación del balanceador"
                value={siteSelectorValue}
                onChange={(e) => handleSiteSelectChange(e.target.value)}
                className="input-field cursor-pointer font-medium flex-1"
              >
                <option value="">Sin Sitio (General)</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}{site.latitude && site.longitude ? ' 📍' : ''}
                  </option>
                ))}
                <option value="__new__">+ Crear nuevo sitio...</option>
              </select>
            </div>

            {siteError && (
              <p className="text-xs text-destructive mt-1">{siteError}</p>
            )}

            {siteMode === 'create' && (
              <div className="mt-2 p-3 border border-brand-500/30 bg-brand-500/5 rounded-lg space-y-2 animate-fade-in">
                <p className="text-xs font-semibold text-brand-400 uppercase tracking-wider">Nuevo sitio</p>
                <div className="flex gap-2 items-center">
                  <input
                    autoFocus
                    type="text"
                    value={siteInput}
                    onChange={(e) => setSiteInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateSite() } }}
                    placeholder="Nombre del sitio (ej. Torre Norte)"
                    className="input-field flex-1 text-sm"
                  />
                  <button
                    type="button"
                    disabled={!siteInput.trim() || createSiteMutation.isPending}
                    onClick={handleCreateSite}
                    className="px-3 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-sm font-semibold transition-all disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                  >
                    {createSiteMutation.isPending
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <Plus className="w-3.5 h-3.5" />}
                    Agregar
                  </button>
                  <button
                    type="button"
                    onClick={() => { setSiteMode('normal'); setSiteSelectorValue(''); setValue('site_id', null); setSiteError(null) }}
                    className="p-2 hover:bg-secondary rounded-lg text-muted-foreground transition-colors shrink-0"
                    title="Cancelar"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">Latitud del sitio</label>
                    <input
                      type="number"
                      step="0.000001"
                      value={siteInputLat}
                      onChange={(e) => setSiteInputLat(e.target.value)}
                      placeholder="-0.180653"
                      className="input-field font-mono text-xs py-1.5"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">Longitud del sitio</label>
                    <input
                      type="number"
                      step="0.000001"
                      value={siteInputLng}
                      onChange={(e) => setSiteInputLng(e.target.value)}
                      placeholder="-78.467834"
                      className="input-field font-mono text-xs py-1.5"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Coordenadas GPS del equipo */}
          <div className="grid grid-cols-2 gap-3 pt-2">
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">Latitud</label>
              <input
                type="number"
                step="0.000001"
                placeholder="-0.180653"
                {...register('latitude')}
                className="input-field font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">Longitud</label>
              <input
                type="number"
                step="0.000001"
                placeholder="-78.467834"
                {...register('longitude')}
                className="input-field font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">
              Notas
            </label>
            <textarea
              id="load-balancer-notes"
              rows={3}
              placeholder="Ubicación, observaciones..."
              {...register('notes')}
              className="input-field resize-none"
            />
          </div>
        </div>

        {/* Columna Derecha: Mapa Interactivo */}
        <div className="flex flex-col h-full min-h-[350px]">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-sm font-medium text-foreground flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-brand-400" />
              Marcar ubicación del balanceador en el mapa
            </span>
            <button
              type="button"
              onClick={handleGetLocation}
              className="text-xs text-brand-400 hover:text-brand-300 transition-colors flex items-center gap-1 font-semibold"
            >
              <MapPin className="w-3.5 h-3.5 animate-pulse" />
              Usar mi ubicación actual
            </button>
          </div>

          <div className="flex-1 rounded-lg border border-border overflow-hidden min-h-[300px] lg:h-full relative">
            <MapContainer
              center={mapCenter}
              zoom={12}
              scrollWheelZoom={true}
              style={{ height: '100%', width: '100%', minHeight: '300px', zIndex: 10 }}
            >
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <MapClickHandler onPick={(lat, lng) => { setValue('latitude', lat); setValue('longitude', lng) }} />
              <MapCenterSync center={mapCenter} flyTarget={mapFlyTarget} />
              {latVal && lngVal && (
                <Marker position={[latVal, lngVal]} icon={customMarkerIcon} />
              )}
            </MapContainer>
          </div>
        </div>
      </div>
  )
}
