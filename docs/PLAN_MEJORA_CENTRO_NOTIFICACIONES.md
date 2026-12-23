# Plan: mejora visual del centro de notificaciones

> Estado: Fase A implementada · 2027-01-01

## 1. Problema observado

El centro de notificaciones ya conserva eventos activos y resueltos, su duración, severidad,
seguimiento y cambios de estado. Sin embargo, la información que más necesita el operador queda
dispersa: el estado se muestra como una etiqueta, la ruta de estados aparece como una línea de texto
pequeña y la recuperación se mezcla con la duración. En una tabla ancha cuesta distinguir de un
vistazo qué equipo sigue caído, cuál volvió y cuánto duró la interrupción.

La página actual es `frontend/src/pages/notifications/NotificationsPage.tsx`. Consulta eventos con
`/alerts/events` y el historial de cambios viene en `AlertEvent.timeline` (`at`, `label`,
`severity`). El backend agrega apertura, cambios y recuperación a esa cronología. Por ello la primera
mejora puede ser principalmente de presentación y organización de información existente.

## 2. Objetivos

1. Identificar en segundos los equipos que siguen fuera de línea.
2. Hacer evidente la secuencia **se cayó → cambió de estado → se recuperó**, con hora y duración.
3. Separar el estado operativo de la severidad y del seguimiento humano.
4. Reducir el esfuerzo para filtrar, priorizar y abrir el equipo afectado.
5. Mantener la legibilidad en móvil y accesibilidad sin depender solo del color.

## 3. Propuesta de experiencia

### 3.1 Resumen operativo

Reorganizar la cabecera en contadores clicables que también filtren la lista:

- **Activas**: problemas que siguen ocurriendo.
- **Fuera de línea**: subconjunto de conectividad activa (router, balanceador, AP o cliente,
  según los tipos que entregue el backend).
- **Recuperadas**: eventos resueltos en el periodo visible.
- **Por revisar**: pendientes de seguimiento.

Conservar los contadores de severidad, pero dar prioridad visual a conectividad activa. Mostrar una
leyenda breve de estados y una actualización reciente cuando aporte contexto; no convertir la franja
de actividad de 24 horas en el foco principal.

### 3.2 Lista de alertas como filas visuales

Reemplazar la tabla rígida por filas responsivas (tarjetas en pantallas estrechas). Cada fila tendrá:

1. **Indicador de estado con texto e icono**: `FUERA DE LÍNEA`, `SIN INTERNET`, `DEGRADADO`,
   `RECUPERADO` o estado aplicable. Rojo para caída, ámbar para degradación y verde para recuperación;
   el texto y el icono siempre comunican el estado por sí solos.
2. **Equipo y tipo**: nombre enlazado al perfil, tipo de dispositivo y título breve del evento.
3. **Cronología resumida**: hitos compactos en una sola línea, por ejemplo
   `09:14 Se cayó · 09:22 Sin Internet · 09:41 Se recuperó`, con el estado actual destacado.
4. **Tiempo**: inicio y duración en curso para alertas activas; en resueltas, inicio, recuperación y
   duración total (`27 min`).
5. **Severidad y responsable**: severidad separada del estado operacional; revisión pendiente/en
   curso/revisada y responsable visibles sin abrir el detalle.
6. **Acción**: abrir/cerrar detalle con control explícito; abrir perfil del equipo como acción rápida.

En escritorio se podrán conservar columnas alineadas si la jerarquía anterior permanece clara. En
móvil cada fila pasa a una tarjeta con estado, equipo y duración primero.

### 3.3 Detalle del evento

Al expandir, mostrar una cronología vertical con hora, estado, severidad y duración de cada tramo.
Mantener notas y acciones de revisión en un bloque secundario. El detalle debe aclarar si “recuperado”
es el cierre del evento y quién tomó/revisó el caso, sin confundir esas acciones con la recuperación
automática del equipo.

## 4. Filtros y navegación

- Añadir filtro rápido **Estado**: activas, fuera de línea, degradadas, recuperadas y todas.
- Conservar búsqueda, tipo y revisión; agregar severidad como filtro si cabe sin saturar la barra.
- Hacer que los contadores del resumen apliquen el filtro correspondiente.
- Mantener paginación y refresco automático; comunicar visualmente cuándo una actualización trae
  cambios sin hacer parpadear toda la lista.
- Enlace al perfil del equipo y acceso al detalle de alerta deben ser acciones distintas y claras.

## 5. Reglas de contenido y estados

- **Activo**: `resolved_at == null`; mostrar tiempo transcurrido desde `started_at` y estado actual.
- **Recuperado**: `resolved_at != null`; mostrar hora de recuperación y duración total.
- **Sin historial de transición**: no dibujar una cronología vacía; mostrar inicio y estado disponible.
- **Estados desconocidos**: usar una etiqueta legible derivada del tipo/título y conservar el valor
  original en el detalle técnico.
- La severidad (`critical`, `warning`, `info`) no debe reemplazar el estado de conectividad.
- La cronología puede estar limitada por el backend (`TIMELINE_LIMIT`); no prometer historial completo
  cuando el evento tenga más transiciones que las almacenadas.

## 6. Alcance técnico estimado

### Fase A — Rediseño visual sobre datos actuales (recomendada)

- Reorganizar cabecera, resumen y filas en `NotificationsPage.tsx`.
- Extraer componentes pequeños para insignia de estado, cronología resumida y fila responsiva.
- Reutilizar `AlertEvent.timeline`, `resolved_at`, `started_at` y campos de seguimiento existentes.
- Añadir filtro de estado en cliente/API usando los parámetros actuales cuando sea posible; confirmar
  primero si el endpoint filtra cada caso requerido.

### Fase B — Mejoras de cronología y agrupación (opcional)

- Permitir vista compacta de transiciones en la fila y vista completa en el panel de detalle.
- Evaluar agrupar eventos repetidos del mismo equipo solo si no oculta incidentes distintos ni cambia
  la semántica de revisión.
- Si se necesita filtrar por transición o consultar más historial, ampliar el contrato del endpoint y
  definir retención/paginación antes de alterar persistencia.

## 7. Criterios de aceptación

- Una alerta activa de conectividad se identifica como caída sin abrirla.
- Un evento recuperado muestra explícitamente “Recuperado”, la hora y la duración total.
- Si hubo cambios intermedios, al menos los hitos inicial, actual y recuperación se entienden de un
  vistazo; la cronología completa queda disponible al expandir.
- Severidad, estado operativo y estado de revisión se distinguen visualmente.
- Los estados siguen siendo comprensibles en escala de grises y con lector de pantalla.
- Búsqueda, revisión, paginación, detalle expandido y enlaces al equipo siguen operativos.
- En móvil, la lista no exige desplazamiento horizontal para leer estado, equipo y duración.

## 8. Decisiones para aprobar antes de implementar

1. ¿Aprobar la Fase A como alcance inicial?
2. ¿El resumen principal debe destacar solo conectividad (caídas y recuperaciones) o todas las
   notificaciones operativas por igual?
3. ¿La vista inicial debe mostrar activas y recuperadas juntas (actual) o abrir en “Activas” y dejar
   el historial como filtro/pestaña?
4. ¿Conviene agrupar ciclos repetidos del mismo dispositivo o mantener siempre una fila por evento?

## 9. Recomendación

Implementar primero la Fase A y conservar una fila por evento. La información necesaria para hacer
visibles caídas, cambios de estado y recuperaciones ya existe en el contrato actual. Tras revisar la
nueva jerarquía visual, decidir si vale la pena añadir agrupación o ampliar los filtros del backend.

## 10. Implementación inicial

- El centro ahora ofrece filtros de activas, fuera de línea, degradadas, recuperadas y todas.
- El endpoint `/alerts/events` filtra los estados operacionales antes de paginar.
- Las filas muestran hitos de la cronología con hora y color por severidad; las alertas abiertas
  destacan su duración en curso y las resueltas su duración hasta recuperación.
- Se agregó una presentación en tarjetas para móvil con estado, equipo, duración, cronología breve y
  seguimiento; el detalle completo se expande dentro de la tarjeta.
- El resumen ahora incluye conteos del servidor para fuera de línea, degradadas y recuperadas en 24 h.
- Se conservó el detalle expandible existente para ver la cronología completa y gestionar notas/revisión.
- Verificación realizada: `npm run type-check`, lint dirigido y compilación sintáctica del módulo de
  backend.
