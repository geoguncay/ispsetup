import { useEffect } from 'react'
import { MapContainer, TileLayer, Marker, useMapEvents, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { MapPin, User } from 'lucide-react'
import type { ClientFormCtx } from '../useClientForm'
import { DEFAULT_CENTER, type ClientFormData } from '../schema'
import type { UseFormSetValue } from 'react-hook-form'

// Icono personalizado SVG de Leaflet para evitar problemas de rutas de Vite
const markerSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="%232563eb" width="36" height="36">
    <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
  </svg>
`)}`

const customMarkerIcon = L.icon({
  iconUrl: markerSvg,
  iconSize: [36, 36],
  iconAnchor: [18, 36],
  popupAnchor: [0, -30],
})

/** Escucha los clics en el mapa y guarda las coordenadas. */
function MapEventsHandler({ setValue }: { setValue: UseFormSetValue<ClientFormData> }) {
  useMapEvents({
    click(e) {
      setValue('latitude', Number(e.latlng.lat.toFixed(6)))
      setValue('longitude', Number(e.latlng.lng.toFixed(6)))
    },
  })
  return null
}

/** Sincroniza la vista del mapa cuando cambian las coordenadas. */
function MapController({ center }: { center: [number, number] }) {
  const map = useMap()
  useEffect(() => {
    if (center && center[0] !== DEFAULT_CENTER[0] && center[1] !== DEFAULT_CENTER[1]) {
      map.setView(center, map.getZoom())
    }
  }, [center, map])
  return null
}

/** Paso 1: identificación, contacto y ubicación con mapa. */
export function StepPersonal({ ctx }: { ctx: ClientFormCtx }) {
  const { duplicateClient, errors, handleGetLocation, latVal, lngVal, mapCenter, register, routers, setValue, watchCedula, watchDocType } = ctx
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
      {/* Campos a la izquierda */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-brand-400 text-xs font-semibold uppercase tracking-wider">
          <User className="w-4 h-4" /> Información de Contacto
        </div>

        {/* Apellidos y Nombres */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Apellidos *</label>
            <input
              type="text"
              placeholder="Perez Garcia"
              {...register('last_name')}
              className="input-field"
            />
            {errors.last_name && <p className="text-xs text-destructive mt-1">{errors.last_name.message}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Nombres *</label>
            <input
              type="text"
              placeholder="Juan Andres"
              {...register('first_name')}
              className="input-field"
            />
            {errors.first_name && <p className="text-xs text-destructive mt-1">{errors.first_name.message}</p>}
          </div>
        </div>

        {/* Cédula/RUC y Teléfono */}
        <input type="hidden" {...register('document_type')} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">
              Cédula / RUC *{' '}
              {watchCedula && watchCedula.length > 0 && (
                <span className="ml-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-brand-500/10 text-brand-400 border border-brand-500/20">
                  {watchDocType === 'ruc' ? 'RUC' : 'Cédula'}
                </span>
              )}
            </label>
            <input
              type="text"
              placeholder="Cédula (10 dígitos) o RUC (13 dígitos)"
              {...register('cedula')}
              className="input-field font-mono"
            />
            {errors.cedula && <p className="text-xs text-destructive mt-1">{errors.cedula.message}</p>}
            {!errors.cedula && duplicateClient && (
              <p className="text-xs text-amber-500 mt-1">
                Ya existe un cliente con esta identificación: {duplicateClient.full_name}.
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Teléfono </label>
            <input
              type="text"
              placeholder="0999999999"
              {...register('phone')}
              className="input-field font-mono"
            />
            {errors.phone && <p className="text-xs text-destructive mt-1">{errors.phone.message}</p>}
          </div>
        </div>

        {/* Correo Electrónico y Fecha de Registro */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Correo Electrónico *</label>
            <input
              type="email"
              placeholder="ejemplo@correo.com"
              {...register('email')}
              className="input-field"
            />
            {errors.email && <p className="text-xs text-destructive mt-1">{errors.email.message}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Fecha de Registro *</label>
            <input
              type="date"
              {...register('created_at')}
              className="input-field"
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker()
                } catch {
                  // ignore
                }
              }}
              onFocus={(e) => {
                try {
                  e.currentTarget.showPicker()
                } catch {
                  // ignore
                }
              }}
            />
            {errors.created_at && <p className="text-xs text-destructive mt-1">{errors.created_at.message}</p>}
          </div>
        </div>

        {/* Dirección */}
        <div>
          <label className="block text-sm font-medium text-foreground mb-1.5">Dirección de Domicilio *</label>
          <input
            type="text"
            placeholder="Calle 12 y Av. Amazonas"
            {...register('address')}
            className="input-field"
          />
          {errors.address && <p className="text-xs text-destructive mt-1">{errors.address.message}</p>}
        </div>

        {/* Coordenadas GPS (Inputs manuales) */}
        <div className="grid grid-cols-2 gap-3 border-t border-border/50 pt-3">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Latitud</label>
            <input
              type="number"
              step="any"
              placeholder="-0.180653"
              {...register('latitude')}
              className="input-field font-mono"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Longitud</label>
            <input
              type="number"
              step="any"
              placeholder="-78.467834"
              {...register('longitude')}
              className="input-field font-mono"
            />
          </div>
        </div>
      </div>

      {/* Mapa interactivo a la derecha */}
      <div className="flex flex-col min-h-[300px] lg:min-h-0">
        <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center justify-between mb-2">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <MapPin className="w-4 h-4 text-brand-400" />
            Ubicación en el Mapa
          </span>

          <div className="flex flex-wrap gap-2 w-full sm:w-auto items-center justify-end">
            {/* Centrar por Router / Zona */}
            <select
              onChange={(e) => {
                const rId = e.target.value
                const routerObj = routers.find((r) => r.id === rId)
                if (routerObj && routerObj.latitude && routerObj.longitude) {
                  setValue('latitude', Number(routerObj.latitude))
                  setValue('longitude', Number(routerObj.longitude))
                }
              }}
              className="bg-secondary/40 border border-border/60 text-[11px] text-foreground rounded px-2 py-1 font-sans cursor-pointer focus:outline-none focus:border-brand-500 max-w-[180px]"
              defaultValue=""
            >
              <option value="" disabled>📍 Ir a Nodo / Router...</option>
              {routers
                .filter((r) => r.latitude && r.longitude)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} {r.site_name ? `(${r.site_name})` : ''}
                  </option>
                ))}
            </select>

            <button
              type="button"
              onClick={handleGetLocation}
              className="text-[11px] bg-brand-500/10 hover:bg-brand-500/20 text-brand-400 border border-brand-500/20 rounded px-2.5 py-1 transition-colors flex items-center gap-1 font-semibold"
            >
              <MapPin className="w-3.5 h-3.5 animate-pulse" />
              Mi ubicación
            </button>
          </div>
        </div>

        <div className="flex-1 rounded-lg border border-border overflow-hidden h-72 lg:h-[350px]">
          <MapContainer
            center={mapCenter}
            zoom={12}
            scrollWheelZoom={true}
            style={{ height: '100%', width: '100%', zIndex: 10 }}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            <MapEventsHandler setValue={setValue} />
            <MapController center={mapCenter} />
            {latVal && lngVal && (
              <Marker position={[latVal, lngVal]} icon={customMarkerIcon} />
            )}
          </MapContainer>
        </div>
      </div>
    </div>
  )
}
