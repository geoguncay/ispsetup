import type { ComponentType } from 'react'
import { Globe, Tv } from 'lucide-react'
import {
  SiApple, SiCloudflare, SiDiscord, SiDropbox, SiFacebook, SiGoogle, SiGooglemeet,
  SiGoogledrive, SiIcloud, SiInstagram, SiMeta, SiNetflix, SiOpenvpn, SiPlaystation, SiSpotify,
  SiSteam, SiTelegram, SiTiktok, SiTwitch, SiWhatsapp, SiWireguard, SiX, SiYoutube, SiZoom,
} from 'react-icons/si'
import { FaCloud, FaMicrosoft, FaSkype, FaSlack, FaWindows, FaXbox } from 'react-icons/fa'

type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

/** Icono de marca por clave (la clave viene de la API en `icon`). Sin clave o desconocida: genérico. */
const APP_ICON_COMPONENTS: Record<string, IconComponent> = {
  youtube: SiYoutube, netflix: SiNetflix, primevideo: Tv, disneyplus: Tv, twitch: SiTwitch,
  tiktok: SiTiktok, facebook: SiFacebook, instagram: SiInstagram, whatsapp: SiWhatsapp,
  telegram: SiTelegram, discord: SiDiscord, x: SiX, spotify: SiSpotify, steam: SiSteam,
  xbox: FaXbox, playstation: SiPlaystation, teams: FaMicrosoft, zoom: SiZoom, googlemeet: SiGooglemeet,
  skype: FaSkype, slack: FaSlack, dropbox: SiDropbox, googledrive: SiGoogledrive, onedrive: FaCloud,
  icloud: SiIcloud, windows: FaWindows, apple: SiApple, google: SiGoogle, microsoft: FaMicrosoft,
  cloudflare: SiCloudflare, meta: SiMeta, wireguard: SiWireguard, openvpn: SiOpenvpn,
}

/** Icono de una app: marca si el catálogo la conoce, o el globo genérico para dominios dinámicos. */
export function AppIcon({ icon, className }: { icon: string | null | undefined; className?: string }) {
  const Component: IconComponent = (icon && APP_ICON_COMPONENTS[icon]) || Globe
  return <Component className={className ?? 'h-4 w-4 shrink-0'} aria-hidden />
}
