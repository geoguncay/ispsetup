# Plan: planes, promociones, instalación con permanencia y catálogo de servicios

> Fecha: 2026-12-15 · Rama base: `main`
> Relacionado: `docs/PLAN_FACTURACION_CLIENTE.md` y la integración futura con el SRI.

## 1. Qué hay hoy

### Planes de internet
- `models/plan.py`: nombre, descripción, precio (con o sin IVA incluido), velocidades, ráfaga (burst),
  address-list y cola padre. También guarda la política de consumo (FUP), pero **no se aplica** (no hay
  motor de consumo).
- **Editar un plan se aplica en el acto a todos sus clientes:**
  - El precio nuevo entra en la próxima factura de todos. No hay opción de esperar al próximo ciclo,
    programar una fecha ni conservar el precio a los clientes actuales.
  - La velocidad nueva se envía a MikroTik solo para los clientes de **IP fija activos**. Los clientes
    **PPPoE no se actualizan**, porque el perfil del router no se vuelve a sincronizar (es un error que hay
    que corregir).
- `client_plans` no guarda precio propio: todos pagan el precio del catálogo. No hay descuentos por
  cliente, promociones, plan descontinuado (no se ofrece a nuevos, pero se mantiene a los actuales) ni
  cargo por reconexión.
- El **cambio de plan de un cliente** sí permite elegir entre aplicar ya (con prorrateo) o al iniciar el
  próximo periodo, y hay cambio masivo.

### Servicios e instalación
- **Catálogo único "Personalizado"** (`/custom-services`): nombre, precio, IVA incluido o no, recurrente
  o no, y activo.
- La relación con el cliente (`client_custom_services`) es una tabla puente sin datos propios: no guarda
  precio por cliente, cantidad ni fechas.
- **La instalación** es un servicio no recurrente: entra en la primera factura y luego se quita del
  cliente. No queda constancia de que la tuvo, ni de si fue gratis.
- **No existen** la permanencia, el cargo por cancelación anticipada ni la **baja del cliente**. Solo se
  puede eliminar, lo que borra su historial y sus facturas.
- **Resumen del alta** (`SummaryPanel.tsx`): plan, cantidad de servicios extra, total mensual y monto de
  la primera factura, sin desglose.

## 2. Objetivo

1. **Planes más completos**: estado (activo, descontinuado u oculto), tipo, medio, permanencia mínima,
   instalación sugerida, cargo por reconexión y datos fiscales.
2. **Cambios de plan controlados**: al editar precio o velocidad se elige si aplica ya, al terminar el
   ciclo de cada cliente, en una fecha, o solo a clientes nuevos.
3. **Promociones y descuentos** con vigencia, duración, condiciones y permanencia.
4. **Instalación** pagada o gratis con permanencia, con cargo por cancelación anticipada.
5. **Alta del cliente** con plan, promoción, instalación y servicios, y un resumen detallado.
6. **"Personalizado" pasa a "Servicios adicionales".**
7. **Baja del servicio** con cálculo y facturación del cargo por cancelación.

## 3. Planes de internet

### 3.1 Campos nuevos en `plans`

| Campo | Para qué |
|---|---|
| `status`: `active` \| `discontinued` \| `hidden` | `discontinued`: no aparece en el alta, pero sus clientes lo mantienen. `hidden`: solo lo asigna un administrador (planes corporativos o a medida) |
| `category`: `residential` \| `business` \| `other` | Filtros, reportes y contrato |
| `medium`: `fiber` \| `radio` \| null | Filtra los planes en el alta según el medio elegido |
| `commitment_months` | Permanencia mínima propia del plan, por ejemplo un precio especial con contrato de 12 meses (null = sin permanencia) |
| `default_installation_type_id` | Instalación sugerida al elegir el plan en el alta |
| `reconnection_fee` | Cargo por reconexión tras una suspensión por mora (null = usa el valor de Ajustes; 0 = no cobra) |
| `tax_rate` (null = tasa global), `sri_code` | Preparación para el SRI |
| `sort_order`, `highlight` | Orden y plan destacado en el alta |

### 3.2 Precio pactado por cliente

Se agrega `agreed_price` (null = precio del catálogo) a `client_plans`, con `price_locked_until`
(opcional). Sirve para:
- **Conservar el precio** a los clientes actuales cuando el plan sube.
- Un **precio especial** individual sin crear un plan nuevo; requiere permiso de administrador y queda en
  la auditoría.

La facturación usa `agreed_price` si existe, y si no, el precio del catálogo.

### 3.3 Cambios programados del plan

Al guardar un plan con cambios en **precio o velocidad**, se abre un diálogo:

```
Este plan tiene 143 clientes. ¿Cuándo se aplica el cambio?
 (•) Al terminar el ciclo de cada cliente (recomendado)
 ( ) Inmediatamente (precio en la próxima factura, velocidad en MikroTik ahora)
 ( ) En una fecha: [01/02/2027]
 ( ) Solo a clientes nuevos (los actuales conservan $25.00)
 [x] Avisar a los clientes (cuando haya notificaciones a clientes)
 Vista previa: 143 clientes · ingreso mensual $3,575 → $4,147 (+$572)
```

Tabla `plan_changes`: `plan_id`, valores anteriores y nuevos (JSON), `apply_mode` (`immediate` |
`next_cycle` | `scheduled` | `new_clients_only`), `effective_at`, `status` (`scheduled` | `applying` |
`applied` | `cancelled`), clientes afectados y aplicados, usuario y fecha.

- **`immediate`**: actualiza el catálogo y sincroniza MikroTik para todos (IP fija **y PPPoE**, como tarea
  en segundo plano con avance, igual que el cambio masivo).
- **`next_cycle`**: el catálogo queda igual para los clientes actuales. Cada cliente lo recibe en su
  próxima generación de factura, con el mismo mecanismo que ya usa el cambio de plan diferido
  (`pending_plan_id`). Los clientes nuevos reciben el valor nuevo desde ya.
- **`scheduled`**: una tarea lo aplica en la fecha indicada.
- **`new_clients_only`**: a los clientes actuales se les fija `agreed_price` con el precio anterior.
- Un cambio programado se puede ver y cancelar desde la ficha del plan.
- Los cambios de **nombre, descripción y ráfaga** siguen aplicándose en el acto.

### 3.4 Cargo por reconexión

- Ajustes → Suspensión: `reconnection_fee_enabled` y un valor predeterminado; el plan puede cambiarlo.
- Al reactivar a un cliente suspendido **por mora**, se agrega la línea `kind="reconnection"` a una factura
  nueva o a la próxima, según Ajustes. Las suspensiones manuales o voluntarias no lo generan.
- Se puede exonerar al reactivar (solo administradores, con motivo).

### 3.5 Pendiente aparte
La aplicación real del FUP (reducción por consumo) depende del motor de consumo por ciclo y queda fuera de
este plan.

## 4. Promociones y descuentos

### 4.1 Catálogo `promotions`

| Campo | Notas |
|---|---|
| `name`, `description`, `code` (opcional) | Por ejemplo "Navidad 2026: 50 % por 3 meses" |
| `discount_type` | `percent` · `fixed_amount` (−$5) · `fixed_price` (el plan queda en $15) · `free_months` (N meses sin costo) |
| `value` | Porcentaje, monto o precio, según el tipo |
| `duration_months` | Cuántas facturas dura (null = permanente) |
| `applies_to` | `plan` · `services` · `installation` · `all` |
| `plan_ids` | Planes donde aplica (vacío = todos) |
| `valid_from`, `valid_to` | Período en que **se puede contratar**, no la duración del descuento |
| `eligibility` | `new_clients` · `existing_clients` · `all` |
| `commitment_months` | Permanencia que exige (null = ninguna) |
| `stackable` | Si se combina con otras promociones o con descuentos manuales |
| `max_redemptions`, `redemptions` | Cupo total |
| `active` | |

### 4.2 Descuentos aplicados al cliente: `client_discounts`

Guarda una **copia** de la promoción al momento de aplicarla, para que editar la promoción no cambie lo
ya pactado.

| Campo | Notas |
|---|---|
| `client_id`, `promotion_id` (null si es manual) | |
| `source` | `promotion` · `manual` · `legal` (descuentos de ley, si aplican; a verificar) |
| `discount_type`, `value`, `applies_to` | Copia |
| `start_period`, `cycles_total`, `cycles_applied` | Vence solo al completar los ciclos |
| `end_date` (alternativa a ciclos) | Para descuentos con fecha fija |
| `reason`, `created_by` | Obligatorio en descuentos manuales |
| `status` | `active` · `finished` · `cancelled` · `lost` (perdido por baja o cambio de plan, ver 4.4) |

Los descuentos **manuales** (vecino, compensación por fallas, corporativo) se aplican desde el perfil del
cliente. Requieren permiso de administrador y motivo, y quedan en la auditoría.

### 4.3 En la factura
- El descuento va **en la misma línea** del plan o servicio (`invoice_items.discount_amount`), no como
  línea negativa: `Plan 50M · $25.00 · desc. −$12.50 (Navidad 2026, 2/3) · $12.50`. Es lo que pide el XML
  del SRI.
- Orden del cálculo: precio pactado → descuento → impuesto. Con precio "IVA incluido" se separa primero la
  base, se descuenta y se recalcula el IVA.
- Si hay varios descuentos combinables, se aplican en orden: primero el precio fijo, luego los montos y al
  final los porcentajes. El total nunca baja de $0.
- El prorrateo de la primera factura se aplica **después** del descuento.
- `cycles_applied` sube solo cuando la factura se emite (no cuando se paga). Si la factura se anula, el
  ciclo se devuelve.

### 4.4 Promociones y permanencia
- Una promoción con permanencia extiende o crea la permanencia del cliente. Si ya tiene una, gana la que
  termina más tarde.
- **Cargo por cancelación**: con el modo proporcional (ver 5.3) se recupera la parte **no amortizada de
  los beneficios recibidos**: instalación bonificada + descuentos de la promoción. Por ejemplo, si recibió
  $37.50 de descuento con 12 meses de permanencia y se va en el mes 7, se recuperan $37.50 × 5 / 12 =
  $15.63. Es coherente con la regla de cobrar solo beneficios pendientes.
- **Cambio de plan durante una promoción**: si el plan nuevo no está incluido en la promoción, se avisa en
  el diálogo y el descuento pasa a `lost` al aplicar el cambio. Si está incluido, el descuento continúa.

### 4.5 Pantallas
- **Servicios → Promociones**: lista con vigencia, cupos usados, clientes con la promoción activa y
  descuento total otorgado en el mes.
- Reporte **"Promociones que terminan"**: clientes cuyo descuento vence este mes o el próximo (para
  avisarles o retenerlos).

## 5. Instalación

### 5.1 `installation_types` (catálogo)

| Campo | Notas |
|---|---|
| `name` | "Instalación fibra", "Instalación antena gratis 12 m" |
| `mode` | `paid` \| `free_commitment` |
| `price` | Costo real. En el modo gratis es el **valor de referencia** para la penalidad y el descuento mostrado |
| `price_includes_tax`, `tax_rate` | Igual que planes y servicios |
| `commitment_months` | Obligatorio en `free_commitment`; opcional en `paid` |
| `early_termination_mode` | `prorated` (predeterminado) \| `fixed` \| `remaining_months` |
| `early_termination_value` | Monto fijo o por mes, según el modo |
| `medium` | `fiber` \| `radio` \| null |
| `description`, `active` | |

### 5.2 `client_installations` (lo pactado con cada cliente)

| Campo | Notas |
|---|---|
| `client_id`, `installation_type_id` | |
| `name`, `mode`, `list_price`, `charged_amount`, `discount_amount` | Copia; `charged_amount` es editable en el alta, con motivo |
| `price_includes_tax`, `tax_rate` | Copia |
| `installed_at` | **La permanencia cuenta desde aquí** (decisión 4) |
| `commitment_months`, `commitment_end` | |
| `early_termination_mode`, `early_termination_value` | Copia |
| `charge_mode` | `first_invoice` \| `separate_invoice` (sin cuotas por ahora, decisión 1) |
| `invoice_id`, `status` | `pending` · `charged` · `in_commitment` · `completed` · `terminated_early` · `waived` |
| `termination_invoice_id`, `termination_fee`, `waived_reason` | Se llenan en la baja |
| `price_change_reason`, `notes`, `created_by` | |

### 5.3 Cargo por cancelación anticipada

`services/contract.py::early_termination_fee(client, at)` suma lo que falta recuperar de **todos los
beneficios con permanencia**: la instalación (5.2) y las promociones (4.4).

| Modo | Cálculo |
|---|---|
| `prorated` (predeterminado) | beneficio recibido × meses que faltan / meses de permanencia |
| `fixed` | valor configurado |
| `remaining_months` | valor × meses que faltan |

Los meses que faltan se cuentan como meses enteros, redondeados hacia arriba. Fuera de la permanencia el
cargo es 0.

> ⚠️ `fixed` y `remaining_months` quedan disponibles, pero hay que validarlos con el asesor legal
> (regulación de la ARCOTEL).

### 5.4 En la factura
- **Pagada**, `first_invoice`: línea `kind="installation"` en la primera factura, sin prorrateo.
- **Pagada**, `separate_invoice`: al guardar el cliente se emite una factura solo de instalación.
- **Gratis**: línea informativa con el precio de referencia y 100 % de descuento: `Instalación (bonificada,
  permanencia 12 meses)` · $60.00 · −$60.00 · $0.00.

## 6. Servicios adicionales

- `custom_services`: se agregan `category` (`addon` · `one_time` · `equipment_rental`), `tax_rate` y
  `sri_code`.
- `client_custom_services` pasa a tener datos propios: `unit_price` (precio pactado), `quantity`,
  `start_date`, `end_date` y `notes`.
- Al editar el precio de un servicio se usa el mismo diálogo de 3.3 (ya, al próximo ciclo, en una fecha, o
  solo para nuevos).
- Las promociones pueden aplicar a servicios (`applies_to = services`).

## 7. Facturación (cambios comunes)

- `billing_cycle.build_invoice_items` / `compute_invoice_amount` pasan a usar:
  - el precio pactado o el del catálogo;
  - los descuentos activos (con su ciclo);
  - la instalación pendiente;
  - los servicios con cantidad y precio pactado;
  - el cargo por reconexión pendiente.
- `invoice_items.discount_amount` y `discount_label` (nombre de la promoción y ciclo, por ejemplo "2/3").
- `POST /clients/preview-billing` calcula la primera factura y la mensualidad en el backend. El formulario
  y el resumen dejan de calcular por su cuenta (`getSimulation()`).
- `next-invoice-preview` y `billing/summary` incluyen los descuentos, la instalación y la reconexión.

## 8. Baja del servicio

Nuevo flujo **"Dar de baja"** en el perfil (distinto de "Eliminar", que queda solo para registros
erróneos):

1. Se piden la fecha de baja y el motivo (cambio de proveedor, mudanza, mal servicio, económico, otro).
2. El sistema muestra:
   - La deuda pendiente.
   - La permanencia: meses que faltan y cargo calculado (instalación + promociones), con desglose.
   - **Exonerar** el cargo o editar el monto: **solo administradores**, con motivo y auditoría
     (decisión 5).
   - **Mes en curso** (decisión 3): si el periodo ya está facturado, no se devuelve nada; si no lo está,
     se facturan solo los días usados hasta la fecha de baja.
3. Al confirmar:
   - Factura con `kind="early_termination"` y la tasa de IVA configurada (decisión 6).
   - Cliente `retired` (`terminated_at`, `termination_reason`), corte en MikroTik, plan `cancelado`,
     descuentos en `lost`, equipos en comodato "por retirar".
   - La instalación queda en `terminated_early` o `completed`.
4. Los clientes retirados quedan fuera de la facturación y la suspensión automáticas, pero siguen en
   reportes, estado de cuenta y cobranza.

## 9. Frontend

### 9.1 Menú
```
Servicios
 ├─ Planes                 (ampliado)
 ├─ Promociones            (nuevo)
 ├─ Instalaciones          (nuevo)
 └─ Servicios adicionales  (antes "Personalizado")
```

### 9.2 Formulario de plan (por pestañas)
- **General**: nombre, descripción, categoría, medio, estado y orden.
- **Precio**: precio, IVA incluido, tasa propia, permanencia mínima, instalación sugerida, cargo por
  reconexión.
- **Velocidad**: velocidades, ráfaga, address-list y cola padre.
- **Uso justo (FUP)**: como hoy, con el aviso de que todavía no se aplica.
- **Historial**: cambios aplicados y programados (con opción de cancelar), y clientes con precio pactado.

### 9.3 Alta del cliente (paso 4 "Plan y servicios")
```
┌ Plan ───────────────────────────────────────┐
│ [Plan 50M · $25.00 ▾]   (solo planes activos del medio elegido)
├ Promoción ──────────────────────────────────┤
│ [Navidad 2026 · 50 % por 3 meses ▾]         │
│ Exige permanencia de 12 meses               │
├ Instalación ────────────────────────────────┤
│ (•) Ninguna  ( ) Pagada  ( ) Gratis         │
│ [Instalación fibra · $60.00 ▾]  Monto [60.00]  Cobro [1ª factura ▾]
│ Permanencia: 12 meses → hasta 15/12/2027    │
├ Servicios adicionales ──────────────────────┤
│ IP fija   1 × $5.00   [×]   [+ Agregar]     │
└─────────────────────────────────────────────┘
```

### 9.4 Resumen
```
Plan y facturación
  Plan 50M ..................... $25.00 / mes
    Navidad 2026 −50 % ......... −$12.50 (3 meses)
  IP fija ...................... $5.00 / mes
  Mensualidad con promoción .... $17.50  (luego $30.00)
  Instalación fibra ............ Gratis (ref. $60.00)
  Permanencia .................. 12 m · hasta 15/12/2027
  Primera factura (01/2027) .... $9.10
    Plan prorrateado 15 días, con descuento · IP fija prorrateada · Instalación $0.00
```

### 9.5 Perfil del cliente
- Tarjeta **"Contrato"**: plan y precio pactado, promociones activas (ciclo 2 de 3), instalación,
  permanencia (mes 4 de 12) y "cargo si se retira hoy".
- Acciones: **aplicar descuento** (administradores), **dar de baja** y precio especial.

## 10. Fases

### Fase 1 — Catálogos
- Migración: campos nuevos de `plans`, `installation_types`, `promotions`, ampliación de `custom_services`
  y de `client_custom_services`, `agreed_price` en `client_plans`, `discount_amount`/`discount_label` en
  `invoice_items`.
- API y pantallas: planes con pestañas, promociones, instalaciones y servicios adicionales; menú
  reorganizado.
- Corrección: sincronizar el perfil PPPoE cuando cambia la velocidad de un plan.
- Tests de modelo y API.

**Estado (2026-12-16): implementada.** Migración `0037_service_catalogs`; modelos `InstallationType` y
`Promotion`; API `/installation-types` y `/promotions`; `services/plan_sync.py`; tests en
`tests/test_service_catalogs.py`. Páginas Planes (por pestañas), Promociones, Instalaciones y Servicios
adicionales. Decisiones y comportamientos:

- **Ya tienen efecto**: el estado del plan (los descontinuados no se ofrecen en el alta ni en el cambio de
  plan; los ocultos, solo a administradores), la tasa de impuesto propia de planes y servicios en la
  factura, la categoría del servicio (define si es recurrente) y el orden del catálogo.
- **Solo se guardan** (se usan en fases posteriores): permanencia del plan, instalación sugerida, cargo por
  reconexión, código SRI, medio, promociones, `agreed_price`, columnas nuevas de `client_custom_services` y
  `invoice_items.discount_amount`.
- Editar un plan solo toca MikroTik si cambia algo de red (nombre, velocidad, ráfaga, address-list, cola
  padre). Los PPPoE se actualizan por perfil (uno por router); si cambia el nombre, el perfil se renombra
  en la base y cada secret pasa al perfil nuevo, conservando deshabilitados a los suspendidos. El perfil con
  el nombre anterior queda en el router.
- Un servicio adicional asignado a clientes ya no se puede eliminar (antes desaparecía en silencio de su
  facturación).
- Una promoción ya aplicada a clientes no se puede eliminar; se desactiva.

### Fase 2 — Cambios programados de planes y servicios
- `plan_changes` + diálogo de aplicación + vista previa de impacto.
- Aplicación `immediate` en segundo plano, `next_cycle` en la generación de facturas, `scheduled` con una
  tarea diaria y `new_clients_only` con precio pactado.
- Tests: cada modo, cancelación, clientes suspendidos, cliente con cambio de plan propio ya pendiente.

**Estado (2026-12-16): implementada.** Migración `0038_plan_changes`; `services/plan_changes.py`;
tareas `app.workers.plan_changes` (sincronización en segundo plano y aplicación diaria a las 00:05); API
`/plans/{id}/change-preview`, `/custom-services/{id}/change-preview` y `/plan-changes` (lista y
cancelación); tests en `tests/test_plan_changes.py`. Cómo quedó cada modo:

- **Inmediatamente**: cambia el catálogo; el precio nuevo va en la próxima factura de todos.
- **Al terminar el ciclo** (por defecto en el diálogo): cambia el catálogo (los clientes nuevos ya pagan el
  precio nuevo) y cada cliente actual queda con el precio anterior como `agreed_price` hasta el inicio de su
  siguiente periodo. `next_cycle` reutiliza así el precio pactado, sin un mecanismo aparte.
- **En una fecha**: nada cambia hasta ese día; la tarea diaria lo aplica como «Inmediatamente». Se puede
  cancelar desde la tarjeta del plan o servicio. Mientras haya uno programado, no se acepta otro cambio de
  precio o velocidad.
- **Solo clientes nuevos**: los actuales conservan el precio anterior hasta la fecha elegida (12 meses por
  defecto, decisión 10).
- **Velocidad** (decisión propia, a confirmar): en MikroTik todos los clientes de un plan comparten el perfil
  PPPoE, así que la velocidad no se puede diferir cliente por cliente. En «al terminar el ciclo» y «solo
  clientes nuevos» se aplica a todos en el acto, y el diálogo lo avisa; para diferirla se usa «en una
  fecha». Si solo cambia la velocidad, el diálogo ofrece únicamente «inmediatamente» y «en una fecha».
- Los clientes que ya tienen un precio pactado vigente no se tocan. Al facturar un periodo que empieza
  en la fecha de fin o después, el precio pactado se borra.
- El precio pactado también se usa en el prorrateo al cambiar de plan.
- Servicios adicionales: lo mismo, con `client_custom_services.unit_price` y `price_locked_until`.
- Sin `apply_mode`, la API mantiene el comportamiento anterior (inmediato).

### Fase 3 — Descuentos en la facturación
- `client_discounts`, cálculo de descuentos en `build_invoice_items`, conteo de ciclos y su reverso al
  anular.
- Descuentos manuales desde el perfil, con auditoría.
- Cargo por reconexión.
- Tests: cada tipo de descuento, combinables, prorrateo + descuento, IVA incluido o no, anulación.

**Estado (2026-12-16): implementada.** Migración `0039_client_discounts`; modelos `ClientDiscount`,
`ClientDiscountUse` y `ClientCharge`; `services/discounts.py`, `services/reconnection.py`;
`api/client_discounts.py`; tests en `tests/test_client_discounts.py`.
- **Descuentos**: tabla `client_discounts` con copia de la promoción (nombre, tipo, valor, alcance, planes,
  combinable, ciclos). Empiezan en el primer periodo sin facturar. Cada factura mensual que los aplica deja
  un registro en `client_discount_uses`; al completar los ciclos pasan a `finished`. Con fecha de fin (en vez
  de ciclos) dejan de aplicar a los periodos que empiezan después de ella.
- **Cálculo** (`billing_cycle._invoice_lines`): precio pactado → descuento → prorrateo. Orden de los
  combinables: precio fijo, monto, porcentaje, meses gratis; ninguna línea baja de $0. Los montos fijos están
  en los términos del ítem (si el precio no incluye IVA, se les suma). Un `fixed_amount` con alcance
  "servicios" o "todo" es un monto por factura que se reparte entre las líneas hasta agotarse. La línea
  guarda `unit_price` (antes del descuento), `discount_amount` y `discount_label` ("Navidad (2/3)"); el PDF
  muestra la columna «Desc.» solo si hay descuento.
- **Reverso**: anular o eliminar la factura devuelve el ciclo (y reabre el descuento si se había cerrado
  por completarlo) y deja otra vez pendiente el cargo por reconexión que llevaba.
- **Una sola a la vez** (decisión 9): se rechaza (409) un descuento si hay uno activo, salvo que el nuevo y
  todos los activos sean combinables.
- **Perfil → Facturación → «Descuentos y cargos»**: aplicar una promoción vigente (valida plan,
  elegibilidad y cupo; suma un canje) o un descuento manual o de ley (motivo obligatorio); cancelar con
  motivo; exonerar un cargo pendiente. Solo administradores; todo queda en la auditoría.
- **Cambio de plan**: si el plan nuevo no está en la promoción, la vista previa lo avisa
  (`discounts_lost`) y el descuento pasa a `lost` al aplicar el cambio (también en los cambios diferidos).
- **Reconexión**: Ajustes → Cobranza (no en Suspensión: es un cargo, junto al recargo por mora) activa el
  cargo y su valor predeterminado (IVA incluido); el plan puede tener el suyo. Se genera al reactivar solo
  si la suspensión abierta vino de una factura vencida (`SuspensionLog.invoice_id`): manual, por pago o por
  reactivación programada. Queda en `client_charges` y entra en la próxima factura mensual como línea
  `reconnection`. Al reactivar desde el perfil se muestra el monto y un administrador puede exonerarlo con
  motivo.
- Los descuentos a la instalación (`applies_to = installation`) quedan para la Fase 4.

### Fase 4 — Instalación y alta del cliente
- `client_installations`, `services/contract.py` (permanencia y penalidad).
- Alta con plan, promoción, instalación y servicios; `POST /clients/preview-billing`; resumen nuevo.
- Tests: instalación pagada (primera factura y separada), gratis al 100 %, promoción con permanencia.

**Estado (2026-12-16): implementada.** Migración `0040_client_installations`; modelo `ClientInstallation`;
`services/installation.py`, `services/contract.py`, `services/onboarding.py`; tests en
`tests/test_client_installations.py`.
- **Instalación pactada**: al crear el cliente se copia el tipo (precio de lista, IVA, permanencia, modo y
  valor de la penalidad). Los montos se guardan con IVA incluido. El monto cobrado se puede bajar en el alta
  (también el técnico) con motivo obligatorio; la diferencia aparece como descuento en la línea con el motivo
  como etiqueta. No puede superar el precio de lista.
- **En la factura**: la instalación pendiente entra como línea `installation` en la siguiente factura mensual,
  sin prorrateo. Con «factura aparte» se emite al guardar una factura solo de instalación con
  `invoices.kind = "installation"`: esas facturas **no ocupan el periodo** (la generación mensual, la manual y
  las proyecciones las ignoran al buscar si un periodo ya está facturado). La gratis va siempre en la primera
  factura: precio de referencia, 100 % de descuento, «bonificada, permanencia N meses». Si se anula o elimina
  la factura, la instalación vuelve a quedar pendiente.
- **Estados**: `pending` · `charged` · `waived` · `terminated_early`. «En permanencia» y «completada» no se
  guardan: se calculan en `services/contract.py` a partir de la fecha de instalación.
- **Promoción en el alta**: se copia como descuento del cliente desde su primer periodo, con la permanencia
  que exige (`client_discounts.commitment_months`) y suma un canje. Se valida plan, elegibilidad y cupo.
- **Permanencia y penalidad** (`contract_for(db, client)`): beneficios de la instalación y de las promociones
  con permanencia; gana la que termina más tarde. Penalidad = suma de lo que falta recuperar de cada uno
  (`prorated`, `fixed`, `remaining_months`; las promociones siempre prorratean el descuento ya recibido). Meses
  que faltan redondeados hacia arriba. `GET /clients/{id}/contract` lo expone (la tarjeta es de la Fase 5).
- **Vista previa** (`POST /clients/preview-billing`): crea el cliente en un SAVEPOINT, genera su primera
  factura con el código real, calcula la siguiente y deshace todo. Devuelve mensualidad con y sin promoción,
  primera factura con su detalle, factura de instalación aparte, la siguiente y la permanencia.
- **Frontend**: en el paso «Plan y servicios» del alta, tarjetas «Promoción» (solo las vigentes que aplican al
  plan elegido y no son solo para clientes existentes) e «Instalación» (tipos activos del medio elegido; monto,
  motivo y forma de cobro). El panel «Resumen» muestra el cálculo del servidor.
- Pendiente: el paso «Facturación» del formulario sigue con su simulador de fechas propio
  (`getSimulation()`); el resumen ya no depende de él para los montos del alta.

### Fase 5 — Perfil del cliente
- Tarjeta de contrato, edición de instalación y servicios (si aún no se facturaron), precio especial.
- Importación y exportación en Excel con las columnas nuevas.

**Estado (2026-12-16): implementada.** `api/client_contract.py`; tests en `tests/test_client_contract.py`.
- **Tarjeta «Contrato»** (pestaña Facturación del perfil, sobre «Descuentos y cargos»): plan con lo que se
  factura hoy y el precio especial vigente; permanencia «mes 4 de 12» con barra, fecha de fin y **cargo si
  se retira hoy** con su desglose por beneficio; instalaciones con su estado (por facturar, facturada,
  anulada). Las promociones activas siguen en «Descuentos y cargos».
- **Precio especial** (`PUT /clients/{id}/agreed-price`, `POST …/agreed-price/clear`): solo administradores,
  con motivo y auditoría. En los términos del catálogo del plan y **siempre con fecha de fin** (decisión
  10). Rige desde la próxima factura; reemplaza un precio congelado por un cambio de plan.
- **Instalación desde el perfil** (solo administradores, auditado):
  - Agregar una a un cliente existente (reinstalación, mudanza, una que faltó en el alta):
    `POST /clients/{id}/installations`.
  - `PATCH …/installations/{iid}`: monto (con motivo) y forma de cobro **solo mientras no se facture**;
    pasar a «factura aparte» la emite en el acto. La **fecha de instalación** se corrige siempre, con motivo,
    y mueve la permanencia; no puede ser futura.
  - `POST …/installations/{iid}/waive`: anula una instalación sin facturar; no se cobra y deja de contar
    para la permanencia. Una ya facturada se anula anulando su factura (vuelve a «por facturar»).
- **Servicios adicionales**: la edición del cliente ya los cambia; los de pago único salen al facturarse,
  así que solo se pueden quitar mientras no se facturen. No hizo falta un flujo nuevo.
- **Cargo por cancelación**: los meses que faltan no pasan de la permanencia completa (antes de que
  empiece, por ejemplo con inicio de facturación futuro, el cargo es el beneficio completo).
- **Exportación** (detalle «Completa»): columnas `precio_pactado`, `precio_pactado_hasta`, `promociones`,
  `instalacion`, `instalacion_fecha`, `instalacion_monto`, `instalacion_estado`, `permanencia_hasta` y
  `cargo_cancelacion_hoy`, calculadas en lote (`contracts_for`).
- **Importación**: sin columnas nuevas. Cargar precios pactados e instalaciones de clientes que ya existen
  es migración de datos y queda en la Fase 7.

### Fase 6 — Baja del servicio
- Estado `retired`, `GET /clients/{id}/terminate/preview` y `POST /clients/{id}/terminate`.
- Factura de penalidad, exoneración, factura de días usados y exclusión de los procesos automáticos.
- Reportes: bajas del mes, permanencias por vencer, promociones que terminan, penalidades cobradas y
  exoneradas.

**Estado (2026-12-16): implementada.** Migración `0041_client_terminations`; `services/termination.py`,
`api/client_termination.py`, `services/reports/contracts.py`; tests en `tests/test_client_termination.py`.
- **Retirado** = `clients.terminated_at` (más `termination_reason`), en lugar de un estado nuevo: el cliente
  queda `active = false` y su plan `cancelado`, así la facturación y la suspensión automáticas ya lo
  ignoran. Cada baja guarda una fila en `client_terminations` (cargo calculado y cobrado, motivo del ajuste,
  facturas, deuda al retirarse, quién la registró).
- **Endpoints**: `GET /clients/{id}/terminate/preview?at=`, `POST /clients/{id}/terminate` (administrador o
  técnico; cambiar o exonerar el cargo es solo de administradores, con motivo) y
  `GET /clients/{id}/termination`. La fecha de baja no puede ser futura.
- **Mes en curso**: con el periodo sin facturar, factura de ese periodo por los días usados (desde el inicio
  del periodo o de la facturación, hasta la fecha de baja inclusive), con los descuentos en proporción. Con el
  periodo ya facturado no se devuelve nada; los pendientes (cargo por reconexión, servicios de pago único,
  instalación) van en una factura `kind="final"`. Un suspendido con «no facturar mientras está suspendido»
  no paga días.
- **Cargo por cancelación**: factura `kind="early_termination"`, una línea por beneficio (o una «ajustada»
  si el administrador cambió el monto), con la tasa de IVA de **Ajustes > Cobranza** (15 % por defecto). El
  monto lleva el IVA incluido. Las facturas `early_termination` y `final` no ocupan el periodo.
- **Al confirmar**: corte en MikroTik como la suspensión (si ya estaba suspendido no hace falta); si el router
  falla no se guarda nada (502). Descuentos activos → `lost`; instalación en permanencia →
  `terminated_early` con su parte del cargo; se borran suspensiones, reactivaciones y cambios de plan
  programados.
- **Bloqueos**: un retirado no se reactiva (tampoco al pagar su deuda), no se suspende, no cambia de plan ni se
  da de baja otra vez.
- **Equipos**: los que siguen asignados a un retirado son los «por retirar»; aparecen en la vista previa. No
  se agregó un estado nuevo: al quitarlos del cliente quedan devueltos.
- **Reporte «Contratos»** (`GET /reports/contracts` y `/excel`, menú Reportes): bajas del periodo con su
  cargo calculado, cobrado y exonerado (y el motivo), conteo por motivo, permanencias que vencen en los
  próximos 30 a 180 días y promociones a las que les queda un ciclo o vencen en ese plazo. Sin PDF por ahora.
- **Reporte de clientes**: las bajas ahora salen de `client_terminations` (antes contaba cualquier plan
  cancelado, incluidos los cambios de plan) y los retirados ya no cuentan como suspendidos.
- **Frontend**: botón «Dar de baja» en el perfil con su diálogo (deuda, mes en curso, permanencia y cargo,
  exonerar, equipos por retirar), insignia «Retirado» en el perfil y la lista, filtro «Retirados» en la lista
  de clientes, IVA del cargo en Ajustes > Cobranza y la página del reporte.
- La exportación marca a los retirados con estado `retirado`.

### Fase 7 — Migración de datos existentes
- Servicios no recurrentes de instalación → tipos de instalación; clientes con instalación pendiente →
  `client_installations` en `pending`; ya facturados → `charged` sin permanencia.
- Planes existentes → `status=active`, sin permanencia ni reconexión.
- Las facturas históricas no se tocan.

**Estado (2026-12-16): implementada.** `services/legacy_installations.py`; API `GET /installation-types/legacy`
y `POST /installation-types/legacy/convert`; tests en `tests/test_legacy_installations.py`. Sin migración de
Alembic: no se sabe de antemano qué servicio era la instalación, así que la conversión la elige el
administrador desde **Instalaciones → «Traer del sistema anterior»** (el botón solo aparece si queda algo que
convertir).
- **Por cada servicio elegido** (solo de pago único): se crea un tipo de instalación pagada, sin permanencia,
  con el mismo precio, IVA y código SRI (si ya existe uno con ese nombre, se usa ese).
- **Por facturar** (el servicio sigue asignado al cliente): instalación `pending` cobrada en la primera
  factura; si el cliente tenía un precio pactado para el servicio, se respeta. Se le quita el servicio para
  no cobrarla dos veces. Un cliente que ya tiene una instalación por facturar se salta y se informa.
- **Ya facturadas** (línea del servicio en una factura no anulada): instalación `charged` que apunta a esa
  factura, con la fecha de emisión como fecha de instalación y sin permanencia. Las facturas no cambian.
  Desde ahora, anular esa factura deja la instalación otra vez por facturar, como con las nuevas.
- **Vista previa**: «Ver qué cambia» corre lo mismo y lo deshace; luego «Convertir». Es repetible: no
  duplica instalaciones. Opcionalmente desactiva el servicio si ya no queda asignado a nadie. Auditado
  (`CONVERT_LEGACY_INSTALLATIONS`).
- **Planes**: no hizo falta nada; la migración `0037` ya dejó los existentes en `active`, sin permanencia ni
  reconexión.
- Pendiente: cargar precios pactados e instalaciones desde Excel para clientes que ya existen (la
  importación solo actualiza datos de contacto). Hoy se hace cliente por cliente desde la tarjeta «Contrato».

## 11. Decisiones

### Tomadas (2026-12-15)
1. **Cuotas de instalación**: no por ahora; solo primera factura o factura separada.
2. **Cargo por cancelación**: `prorated` por defecto; `fixed` y `remaining_months` disponibles, sujetos a
   revisión legal.
3. **Mes en curso en la baja**: si ya está facturado, no se devuelve; si no, se facturan los días usados.
4. **Permanencia**: cuenta desde la fecha de instalación.
5. **Permisos**: solo los administradores exoneran penalidades, aplican descuentos manuales y fijan
   precios especiales. El técnico puede ajustar el monto de la instalación en el alta, con motivo
   obligatorio.
6. **IVA del cargo por cancelación**: configurable en Ajustes, 15 % por defecto, a confirmar con el
   contador.

### Tomadas (2026-12-16)
7. **Cambio de plan o servicio**: el diálogo propone por defecto "al terminar el ciclo de cada cliente".
8. **Cargo por reconexión**: va en la próxima factura mensual.
9. **Promociones combinables**: solo un descuento a la vez, salvo que la promoción sea `stackable`.
10. **Precio congelado**: siempre tiene fecha de fin. Con "solo clientes nuevos" se pide hasta cuándo se
    conserva el precio anterior (por defecto 12 meses). Al llegar `price_locked_until`, el cliente pasa al
    precio del catálogo en su siguiente ciclo y `agreed_price` se borra.
