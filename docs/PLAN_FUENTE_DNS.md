# Plan: fuente DNS configurable para nombres de apps

## Objetivo

Que ISPSETUP pueda nombrar el tráfico con la fuente DNS que tenga cada red, sin depender de una sola:

- **Caché del router** (predeterminada, ya implementada): lee `/ip/dns/cache`.
- **AdGuard Home**: lee su registro de consultas por la API.
- **Ninguna**: no nombra por DNS; solo catálogo por IP, ASN y puerto.

La lista dinámica de apps (dominio raíz) ya existe en `backend/app/services/apps/catalog.py`. Este plan solo cambia de dónde sale el mapa `IP → dominio`.

## Estado actual

- `backend/app/services/apps/dns_cache.py`: `read_dns_cache(api)` y `build_ip_domain_map(rows)`.
- `backend/app/workers/traffic.py`: `sync_poll_router` llama a `read_dns_cache(api)` en cada tick en modo `api`. Si falla, se registra y el tráfico queda sin nombre DNS.
- Los dominios se clasifican con `classify(name, protocol, port, ip)` en `catalog.py`.

## Decisiones propuestas

1. **Fuente global**, no por router. Es un ajuste de la red, igual que la IP de ISPSETUP. Un override por router queda para después.
2. **Respaldo automático** a la caché del router si la fuente configurada no responde. Se registra el evento.
3. **Frecuencia menor**: la fuente DNS se lee cada 30 o 60 s, no en cada tick de 5 s. Los nombres cambian despacio.
4. **Privacidad**: si la fuente es un registro de consultas, ISPSETUP solo guarda el mapa `IP → dominio` que necesita, no las consultas crudas. Se muestra un aviso en la interfaz.

## Fase 1: interfaz común

Crear `backend/app/services/apps/dns_sources/`:

- `base.py`: `class DnsNameSource(Protocol)` con `fetch_ip_domain_map(since: datetime) -> dict[str, str]`, y una excepción `DnsSourceError`.
- `router_cache.py`: envuelve la lógica actual de `read_dns_cache`.
- `__init__.py`: `get_dns_source(settings) -> DnsNameSource`.

Mover la llamada de `sync_poll_router` a la fuente configurada, con el respaldo.

**Tests:** fuente de caché del router devuelve el mismo mapa que hoy; fallo de la fuente activa el respaldo y registra el evento.

## Fase 2: configuración

- Modelo o ajustes de sistema (`SystemSettings`) con: `dns_source` (`router_cache` | `adguard` | `none`), `dns_source_url`, `dns_source_user`, `dns_source_password_encrypted`, `dns_source_interval_seconds` (30–60).
- La contraseña se cifra con la misma clave Fernet que las contraseñas de routers. No guardar texto plano ni en logs.
- Endpoint `GET/PUT /settings/dns-source` con validación: la URL debe ser `http(s)`, el intervalo acotado, la fuente conocida.
- Interfaz en **Ajustes ▸ Integraciones**, con aviso de qué datos se leen.
- Estado visible en la pestaña Tráfico: fuente activa, última lectura correcta, si está usando respaldo.

**Tests:** cifrado y no exposición de la contraseña en la respuesta de la API; validación de URL e intervalo.

## Fase 3: implementación AdGuard Home

- Leer `GET {url}/control/querylog` con autenticación básica, limitado al último intervalo.
- Extraer por consulta: nombre consultado y las IP de la respuesta. Armar `IP → dominio` con el mismo criterio de la caché (primer nombre gana, solo A/AAAA).
- No guardar IP de cliente ni consultas crudas en la base de datos.

**Antes de cerrar esta fase:** verificar contra la instancia real del usuario. El formato de `querylog` puede cambiar entre versiones de AdGuard Home. Confirmar:
- Nombre exacto de los campos de respuesta (`answer`, `answer_dns`, u otro).
- Si el registro está activado y cuánta retención tiene.
- Que la API acepta el usuario y contraseña configurados.

**Tests:** parseo de una respuesta de ejemplo guardada como fixture (no con datos reales de clientes); respuesta vacía; error de autenticación cae al respaldo.

## Fase 4: fuentes adicionales (opcional)

Pi-hole u otra fuente solo si el usuario lo pide. Cada una es una clase nueva que implementa `DnsNameSource`, sin cambiar el worker.

## Riesgos y límites

- **DoH en navegadores** (puerto 443 a `dns.google`, `cloudflare-dns.com`): no pasa por ninguna fuente DNS de la red. Se necesita bloquearlo en la red si se quiere cubrir.
- **Redirección DNS**: la regla NAT debe apuntar a la IP de AdGuard (`to-addresses`), no solo al puerto 53 del router.
- **Recursos**: AdGuard dentro de un MikroTik compite por RAM y CPU.
- **Legal**: el registro de consultas muestra qué sitios visita cada cliente. Revisar la política de datos antes de activarlo.

## Criterios de aceptación

- Con fuente `router_cache`, el comportamiento es igual al actual.
- Con fuente `adguard`, las apps sin regla en el catálogo aparecen con su dominio raíz.
- Si la fuente falla, el tráfico sigue registrándose y se usa la caché del router.
- La contraseña nunca aparece en respuestas de la API, logs ni en la base en texto plano.
- Tests de backend y `tsc` pasan.
