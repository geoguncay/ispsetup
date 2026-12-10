# Plan: rediseño del modal de registrar / editar cliente

## 1. Situación actual (`frontend/src/pages/clients/ClientFormDialog.tsx`, 2311 líneas)

Un solo componente con 5 pestañas libres (se puede saltar de una a otra sin orden):

| # | Pestaña | Contenido hoy |
|---|---|---|
| 1 | Datos Personales | Apellidos, nombres, cédula/RUC (auto-detecta el tipo), teléfono, correo, fecha de registro, dirección, lat/lng con mapa |
| 2 | Servicios | Plan (inicial al crear; en edición, cambio inmediato o al próximo periodo + vista previa), fecha de corte, servicios de valor agregado (buscador) |
| 3 | Facturación | Inicio, día de periodo, tipo, anticipación, pago/crédito automático, prorrateo separado, simulación de facturas |
| 4 | Red e Internet | Medio (radio/fibra), router, método de IP (estática/PPPoE), IP o usuario/clave PPPoE, **Equipos Asignados** (mini-formulario: artículo, cantidad, serie, MAC, notas) |
| 5 | Avisos | WhatsApp / correo / SMS (interruptores) |

Problemas detectados:
- **El orden no sigue la lógica del alta.** La red (medio, router, IP) va casi al final, pero es lo que define los equipos y condiciona el plan.
- **Equipos:** se eligen a mano de una lista plana del inventario, sin sugerencias según el medio, y no llevan IP. Quedan escondidos al fondo de "Red".
- **Avisos es decorativo:** `notif_email/sms/whatsapp` solo existen en el formulario, nunca se envían al backend. Lo mismo `dia_pago` y `metodo_pago` (marcados "campos ficticios" en el esquema).
- **Sin guía:** no hay indicador de avance, ni qué falta por pestaña; un error de validación te salta de pestaña.
- **Sin resumen:** no ves en ningún momento qué estás registrando (plan, precio, equipos, primera factura).
- **Mantenimiento:** 2311 líneas en un solo archivo, con formulario, mutaciones, mapa, simulación y equipos mezclados.

## 2. Propuesta

### 2.1 Estructura: asistente (crear) y pestañas (editar), con panel de resumen

- **Crear:** asistente de 5 pasos con indicador de avance, "Siguiente / Atrás", validación por paso (no deja avanzar con errores) y botón "Guardar y crear otro".
- **Editar:** las mismas secciones como pestañas libres (ya conoces el cliente y saltas a lo que quieres cambiar), con punto de aviso en la pestaña que tenga errores.
- **Panel de resumen fijo (columna derecha):** nombre, medio, router/IP o usuario PPPoE, plan y precio, servicios extra, equipos, y la estimación de la primera factura. Se va llenando a medida que avanzas.
- Modal más ancho en pantalla grande, una sola columna de contenido en móvil.

Orden nuevo de pasos (la conexión sube porque define los equipos y el plan):

| Paso | Nombre | Contenido |
|---|---|---|
| 1 | **Cliente** | Identificación, nombres, contacto, dirección y ubicación (mapa). Aviso inmediato si la cédula ya existe |
| 2 | **Conexión** | Medio → Router → Método (IP estática / PPPoE) → IP o usuario/clave PPPoE (con generador de usuario/clave) |
| 3 | **Equipos** | Kit sugerido según el medio (ver 2.2), con IP / credenciales integradas |
| 4 | **Plan y servicios** | Plan (con detalle y velocidades), fecha de corte, servicios de valor agregado |
| 5 | **Facturación y confirmación** | Parámetros de facturación, simulación de facturas y revisión final antes de guardar |

### 2.2 Equipos con kit por defecto según el medio

Al elegir el medio en el paso 2, el paso 3 abre con filas sugeridas (el usuario puede quitarlas, cambiarlas o saltarlas; **ninguna bloquea el guardado**):

| Medio | Equipo sugerido (opcional, ya agregado) | Otros que se pueden añadir con un clic |
|---|---|---|
| Radioenlace | **Antena** | Router, PoE |
| Fibra (GPON) | **ONU** | Router, bridge, otros |

Cada fila trae: artículo del inventario (filtrado por la categoría del equipo, con stock visible), serie, MAC, **IP** y en el caso de no tener permitir crear.

- **IP y conexión integradas:**
  - *IP estática:* el equipo principal puede usar la IP de la conexión del cliente (casilla "Usar la IP del cliente", marcada por defecto) o una propia.
  - *PPPoE:* el equipo principal muestra el usuario PPPoE vinculado; la IP no se copia porque la asigna el router (el perfil del cliente ya muestra la IP de la sesión activa).
- Se evita doble captura: la MAC del equipo principal puede completar la MAC de la IP estática del router.
- En el perfil del cliente, la pestaña **Equipos** pasa a mostrar también la IP.

### 2.3 Mensajería: se descarta

- Se **elimina el paso "Avisos"** y los campos `notif_email / notif_sms / notif_whatsapp` del formulario (no se guardaban en ningún lado).
- Se **quitan los campos ficticios** `dia_pago` y `metodo_pago`, o se conectan de verdad si se decide conservarlos (ver decisiones).
- Se **mantiene** "Servicios de valor agregado" (servicios personalizados) dentro del paso 4.
- *Fuera del modal* la mensajería sigue existiendo en el backend (ver Fase 5 y decisión 1).

### 2.4 Pequeñas mejoras de amabilidad

- Generador de usuario PPPoE (nombre.apellido) y de contraseña, con botón de copiar.
- Etiquetas claras, ayudas cortas y errores bajo cada campo (se conserva la validación de cédula/RUC ecuatoriano).
- Aviso de cambios sin guardar al cerrar.
- Estados vacíos y de carga consistentes en equipos, plan y simulación.

### 2.5 Cambios técnicos

- Dividir el archivo en `frontend/src/pages/clients/form/`: `ClientFormDialog.tsx` (carcasa y navegación), `schema.ts`, `useClientForm.ts` (mutaciones, carga de catálogos), `steps/` (un archivo por paso), `EquipmentKits.ts` (definición de kits), `SummaryPanel.tsx`.
- Backend: columna nueva `ip_address` en `client_inventory_items` (migración Alembic 0015, idempotente), esquemas `ClientInventoryItemCreate/Response`, alta/edición en `clients.py`, exportación si aplica. Tests.
- Perfil del cliente: columna IP en la pestaña Equipos.

## 3. Fases

1. **Reestructura sin cambio de comportamiento:** dividir el archivo, quitar el paso Avisos y los campos ficticios, nuevo orden de pasos. Sin backend.
2. **Nuevo diseño:** asistente al crear, pestañas al editar, indicador de avance, validación por paso, panel de resumen, generador PPPoE, "guardar y crear otro".
3. **Equipos con kits:** sugerencias por medio, filtro por categoría, IP y vínculo con la conexión. Migración + backend + columna IP en el perfil.
4. **Conexión integrada:** MAC del equipo principal → MAC de la IP estática; verificación de IP duplicada en el router al escribirla.
5. **(Opcional, aparte) Limpieza de mensajería en el backend:** ver decisión 1.

## 4. Decisiones

1. **Alcance de "descartar la mensajería".** ¿Solo el modal o también el backend? Hoy existe: envío de SMS (Twilio) al suspender/reactivar (`clients.py`, `payments.py`, `workers/suspension.py`, `services/notifications/twilio_service.py`), ajustes `sms_notifications_enabled`, `suspension_notify_*`, `billing_notify_new_invoice` y las pantallas de Ajustes que los configuran. Vamos a quitar por que se va planea enviar Alertas críticas de suspensión mediante WhatsApp. 
2. **Qué significa la IP del equipo:** ¿IP propia del equipo (gestión, p. ej. la ONU o el router) o la misma IP de la conexión? Propongo permitir ambas (casilla "usar la IP del cliente").
3. **Kits:** Propongo empezar por la categoría y dejar la configuración para después.
4. **Pestañas al crear y editar** 
5. **`dia_pago` y `metodo_pago`:** se eliminan del backend

## 5. Avance

- **Fase 1** (hecha): `ClientFormDialog.tsx` pasó de 2311 a ~125 líneas; la lógica vive en `form/useClientForm.ts`, el esquema en `form/schema.ts` y cada paso en `form/steps/`. Nuevo orden de pestañas: Cliente, Conexión, Equipos, Plan y servicios, Facturación. Se quitó Avisos, `notif_*` y `metodo_pago`. `dia_pago` **se conserva**: no es ficticio, es el selector de "Fecha de corte" y fija `billing_period_start_day`.
- Decisiones: mensajería también se quita del backend (Fase 5); pestañas tanto al crear como al editar; kits por categoría; IP del equipo propia o la del cliente.
- **Fase 2** (hecha): pestañas con indicador de error y salto al primer error, panel de resumen, generador y copia de credenciales PPPoE, "Guardar y crear otro", confirmación al cerrar con cambios y aviso de cédula duplicada.
- **Fase 3** (hecha): kits sugeridos por medio (Antena / ONU, opcionales; Router, Switch, Bridge u otro al añadir), filtro por categoría del inventario, IP propia del equipo o "usa la IP del cliente" (migración 0015) y columna IP en el perfil.
- **Fase 4** (parcial): la verificación de IP duplicada ya la hace el backend; **no** se implementó copiar la MAC del equipo principal a la MAC de la conexión.
- **Fase 5** (hecha): se eliminó Twilio y los envíos de suspensión, reactivación y pago; se quitaron los ajustes de mensajería de Ajustes.

## 6. Rediseño de Ajustes → Facturación (2026-12)

- **Modo de precio** (con o sin impuesto) pasó de Ajustes a cada plan y servicio personalizado: `price_includes_tax` (migración 0016, hereda el valor global previo).
- **Políticas por cliente:** `auto_approve_send` y `stop_billing_when_suspended` (migración 0017). La segunda ya se aplica al generar facturas; la primera queda guardada y se activará cuando exista el envío por WhatsApp.
- **Limpieza:** migración 0018 elimina de `system_settings` 13 columnas (mensajería, avisos, ciclo de facturación y las ya movidas).
- Ajustes → Facturación queda con dos tarjetas: Generación y Vencimiento, con un resumen de la política.
- **Próximas integraciones:** avisos de factura nueva, aviso previo y recordatorios de pago, y el envío de facturas aprobadas, por WhatsApp.
- Pendiente: el formulario del cliente no aplica impuesto al mostrar totales de un plan marcado como "sin impuesto".

