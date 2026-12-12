# Plan: pestaña Facturación del cliente como reporte completo

> Fecha: 2026-12-10 · Rama base: `feat/perfil-client`
> Relacionado: `docs/PLAN_ESTADISTICAS_CLIENTE.md` (sección `billing` del endpoint de estadísticas).

## 1. Qué hay hoy

La pestaña (`frontend/src/pages/clients/profile/tabs/BillingSection.tsx`) apila tres bloques:

| Bloque | Componente | Qué muestra | Limitaciones |
|---|---|---|---|
| Parámetros | `ClientBillingParamsCard.tsx` | ciclo, tipo, anticipación, 5 interruptores | solo lectura, no dice qué efecto tienen |
| Servicios en curso | `tabs/PlansTab.tsx` | plan + servicios adicionales, total mensual | total calculado en el frontend, sin impuestos, distinto del cálculo real (`compute_invoice_amount`) |
| Facturas y pagos | `tabs/BillingTab.tsx` | dos tablas lado a lado | sin totales, filtros, paginación, búsqueda ni relación factura↔pago visible |

Backend: `GET /clients/{id}/invoices`, `GET /clients/{id}/payments`, `GET /clients/{id}/next-invoice-preview`,
recibo PDF por pago (`services/pdf_generator.py`). La deuda se calcula en el frontend (`ClientKpiStrip.tsx`).

### Huecos de modelo detectados (afectan a la fidelidad del reporte)

1. **Un pago = factura pagada, sea cual sea el monto** (`api/payments.py`: marca `paid` sin comparar
   montos). No existen pagos parciales ni sobrepagos.
2. **No hay saldo a favor.** `use_auto_credit` y `auto_apply_payment` se guardan pero ningún servicio
   los usa. Las facturas de ajuste negativas (downgrade) quedan como "factura" suelta.
3. **La factura no tiene líneas.** Solo `amount`, `concept` y la relación con `custom_services`; el
   desglose (plan, prorrateo, servicios, impuesto) se reconstruye al imprimir.
4. **Fechas de pago real vs. vencimiento** existen, pero no se guarda cuándo pasó a `overdue` ni cuándo
   se suspendió por mora (eso está en `suspension_logs`, sin vínculo a la factura).
5. No hay **PDF de factura** ni **estado de cuenta**, solo recibo de pago.

Sin resolver 1 y 2, un "estado de cuenta" mostraría saldos falsos. Por eso la Fase 1 va primero.

## 2. Objetivo

Que la pestaña responda, sin salir del perfil:

1. **¿Cuánto debe hoy y desde cuándo?** → saldo, antigüedad de la deuda, próximo corte/suspensión.
2. **¿Qué se le cobra y por qué?** → factura próxima con desglose real, servicios, impuestos.
3. **¿Cómo ha pagado?** → historial, puntualidad, días de mora, métodos, tendencia.
4. **¿Qué pasó con cada factura?** → línea de tiempo factura → pagos → anulaciones → suspensiones.
5. **¿Qué le puedo entregar al cliente?** → estado de cuenta en PDF/Excel por periodo.

## 3. Diseño de la pestaña (de arriba abajo)

```
┌ Resumen de cuenta ───────────────────────────────────────────────────────────┐
│ Saldo actual  │ Vencido (días) │ Saldo a favor │ Próxima factura │ Puntualidad │
│ $45.00        │ $25.00 · 18 d  │ $0.00         │ $25.00 · 01/01  │ 83 % (12m)  │
│ [Cobrar]  [Nueva factura]  [Estado de cuenta ▾]  [Registrar abono]           │
└──────────────────────────────────────────────────────────────────────────────┘
┌ Antigüedad de deuda ─────────┐ ┌ Facturado vs. pagado (12 meses, barras) ────┐
│ Corriente | 1-30 | 31-60 | 60+│ │                                             │
└──────────────────────────────┘ └─────────────────────────────────────────────┘
┌ Próxima factura (desglose real del backend) ─┐ ┌ Parámetros (con explicación) ┐
│ Plan 20M  01/01–31/01        $25.00          │ │ Prepago · día 1 · 3 d antic. │
│ IP fija                      $5.00           │ │ Suspende tras N días de mora │
│ Subtotal / IVA / Total                       │ │ [Editar]                     │
└──────────────────────────────────────────────┘ └──────────────────────────────┘
┌ Movimientos  [Todo | Facturas | Pagos | Ajustes]  [Periodo ▾] [Estado ▾] [🔍] ┐
│ Fecha  │ Tipo    │ Documento / concepto │ Cargo  │ Abono  │ Saldo │ Estado │ ⋯ │
│ …      │ Factura │ 12/2026 Plan 20M     │ 25.00  │        │ 45.00 │ Vencida│   │
│ …      │ Pago    │ Efectivo · Rec. A1B2 │        │ 20.00  │ 20.00 │        │   │
│ (fila expandible: líneas, pagos aplicados, auditoría)                        │
│ Totales del filtro: cargos · abonos · saldo final          [Exportar]        │
└──────────────────────────────────────────────────────────────────────────────┘
```

Puntos clave:

- **Libro mayor único** con saldo acumulado reemplaza las dos tablas paralelas. Las tablas
  "solo facturas" y "solo pagos" pasan a ser filtros del mismo listado.
- Fila expandible con el detalle: líneas de la factura, pagos aplicados (y a cuáles facturas),
  quién la creó/editó/anuló (desde `audit_logs`), suspensión vinculada.
- El desglose de la próxima factura viene del backend (`next-invoice-preview`), no se suma en el
  frontend; se elimina el cálculo duplicado de `PlansTab.tsx`.
- Los KPIs de la franja superior (`ClientKpiStrip.tsx`) consumen el mismo resumen del backend.

## 4. Fases

### Fase 1 — Modelo contable correcto (backend, imprescindible)

- **Saldo pendiente por factura:** columna `balance_due` en `invoices` (o calculado = `amount` − pagos
  aplicados). Estados: `pending`, `partial`, `paid`, `overdue`, `cancelled`.
- **Aplicación de pagos** tabla `payment_allocations` (`payment_id`, `invoice_id`, `amount`). Un pago puede
  cubrir varias facturas y una factura recibir varios pagos. `payments.invoice_id` queda como atajo
  para el caso simple / compatibilidad.
- **Saldo a favor** (`client_credits` o movimiento de tipo `credit`): el excedente de un pago y las
  facturas de ajuste negativas se convierten en crédito. Implementar por fin `use_auto_credit`
  (aplicar crédito al emitir) y `auto_apply_payment` (aplicar pago a la factura más antigua).
- **Líneas de factura** `invoice_items` (`description`, `quantity`, `unit_price`, `tax_rate`, `tax_amount`,
  `kind` = plan/prorrateo/servicio/ajuste/recargo, `period_start`, `period_end`). `billing_cycle.py` las
  escribe al generar; `pdf_generator.resolve_invoice_line_items` las lee en vez de reconstruirlas.
- Fechas de auditoría en factura: `paid_at`, `overdue_at`, `cancelled_at`, `cancel_reason`.
- Migración Alembic `0024_billing_ledger` con **backfill**: una asignación por cada pago existente,
  una línea por factura existente (plan o `concept`), `paid_at` = fecha del pago.
- Tests: pagos parciales, sobrepago → crédito, anular pago restaura saldo, backfill.

**Estado (2026-12-10): implementada.** Código en `models/billing_ledger.py`, `services/billing_ledger.py`,
migración `0024_billing_ledger`, tests en `tests/test_billing_ledger.py`. Decisiones tomadas:

- Tablas `payment_allocations` y `client_credit_movements` (libro de movimientos; el saldo es la suma).
  `invoices.amount_paid` se guarda desnormalizado y lo mantiene `recompute_invoice`.
- Estados: `pending`, `partial` (abonada, no vencida), `overdue` (vencida con saldo, abonada o no),
  `paid`, `cancelled`.
- `POST /payments` acepta pagos parciales y abonos a cuenta (`client_id` sin `invoice_id`).
  Nuevo `POST /payments/{id}/void` (se rechaza si el saldo a favor que generó ya se usó).
- Un cliente suspendido se reactiva al pagar solo si ya no le queda saldo **vencido**.
- Los ajustes negativos por cambio de plan van al saldo a favor (ya no se crean facturas negativas);
  las facturas manuales exigen monto > 0.
- Anular una factura: los pagos dedicados solo a ella se anulan; la parte de un pago compartido y el
  crédito aplicado vuelven al saldo a favor. Ahora también se pueden anular facturas parciales.
- Datos históricos: una factura pagada con un pago menor se respeta como saldada (el sistema anterior
  la cerraba así); las facturas negativas sin pagar pasan a saldo a favor y se anulan.
- El recibo usa las líneas guardadas y muestra a qué facturas se aplicó el pago, el saldo a favor y lo
  que queda pendiente.

### Fase 2 — Endpoints del reporte

- `GET /clients/{id}/billing/summary` → saldo, vencido, crédito, antigüedad (0/1-30/31-60/60+),
  próxima factura y fecha de suspensión estimada (según `SuspensionSettings`), puntualidad 12 m,
  días medios de mora, ingreso acumulado (LTV), ticket medio, método de pago más usado.
- `GET /clients/{id}/billing/ledger?from=&to=&type=&status=&q=&page=` → movimientos ordenados con
  saldo corrido calculado en SQL (ventana `SUM() OVER`), totales del filtro y paginación.
- `GET /clients/{id}/billing/monthly?months=12` → serie facturado / pagado / pendiente por mes.
- `GET /invoices/{id}` ampliado con `items`, `allocations`, `audit`.
- Reutilizar `services/reports/queries.py` donde ya haya agregados por cliente.
- `ClientKpiStrip` pasa a usar `summary` (se elimina el cálculo de deuda en el frontend).

**Estado (2026-12-10): implementada.** `api/client_billing.py`, `services/billing_report.py`,
`schemas/billing_report.py`, tests en `tests/test_billing_report.py`. Notas:

- El libro (`/billing/ledger`) es un estado de cuenta: facturas = cargos; pagos y ajustes a favor
  (`adjustment`) = abonos. Lo anulado se lista con `affects_balance=false`. Los movimientos internos
  del saldo a favor (aplicado, excedente, devolución) no se listan; el saldo final siempre es
  `deuda abierta − saldo a favor`. Saldo corrido calculado en Python sobre los movimientos del
  cliente (volumen pequeño por cliente); filtros `date_from/date_to/type/status/q/order` y paginación.
- `/billing/summary`: `account_balance`, `open_balance`, `next_due_date`, vencido y antigüedad
  (`current`, `d1_30`, `d31_60`, `d61_90`, `d90_plus`), saldo a favor, próxima factura con desglose,
  suspensión estimada (factura abierta más antigua + `suspension_delay_days`), puntualidad y días de
  mora en la ventana, totales de la ventana y de toda la vida.
- `/billing/monthly`: facturado, cobrado, ajustes y saldo al cierre por mes calendario.
- `POST /billing/apply-credit`: aplica el saldo a favor a las facturas abiertas.
- `ClientKpiStrip` ya usa el resumen (clave de caché bajo `['client-invoices', id]`, así que cobrar o
  anular lo refresca).
- Pendiente para la Fase 3: auditoría por factura en el detalle de la fila.

### Fase 3 — Nueva pestaña (frontend)

Carpeta `frontend/src/pages/clients/profile/billing/`:

- `BillingSummaryCard.tsx` (KPIs + acciones), `DebtAgingBar.tsx`, `BillingMonthlyChart.tsx`
  (misma librería de gráficas que `TrafficTab`), `NextInvoiceCard.tsx`, `BillingParamsCard.tsx`
  (con texto de ayuda por parámetro y botón Editar que abre el formulario en la pestaña Facturación),
  `LedgerTable.tsx` + `LedgerRowDetail.tsx`, `useClientBilling.ts` (queries y mutaciones).
- Mantener todas las acciones actuales (cobrar, editar, anular, eliminar, recibo PDF) en el menú `⋯`
  de cada fila; reemplazar `window.confirm`/modales ad hoc por el diálogo común.
- Filtros y periodo en la URL (`?tab=billing&from=…`) igual que la pestaña.
- `PaymentRegisterDialog`: permitir monto parcial y mostrar cómo se aplicará (facturas + crédito).
- Estados vacíos y de carga coherentes; vista móvil en tarjetas.
- `BillingTab.tsx` y `PlansTab.tsx` se retiran cuando la nueva versión esté completa.

**Estado (2026-12-10): implementada.** Carpeta `frontend/src/pages/clients/profile/billing/`
(`BillingSummaryCard`, `DebtAgingCard`, `NextInvoiceCard`, `BillingMonthlyChart`, `LedgerTable`,
`LedgerRowDetail`, `BillingConfirmDialog`, `useClientBilling`), montada en `tabs/BillingSection.tsx`.
`BillingTab.tsx` y `PlansTab.tsx` se retiraron. Notas:

- Reutiliza `stats/chartKit` y `stats/chartTheme` (colores ya validados con la skill dataviz). La gráfica
  mensual es de barras agrupadas en un solo eje, con leyenda, tooltip y vista de tabla; el saldo al
  cierre va como texto, no como segundo eje.
- Nuevo `GET /clients/{id}/billing/audit` (técnicos y admins) para el historial por factura/pago.
- `PaymentRegisterDialog` admite abono a cuenta (`account`) y avisa cómo se aplicó el pago.
- Exportación CSV del estado de cuenta (todas las filas del filtro). El PDF/Excel es la Fase 4.
- Los filtros no van en la URL todavía (la pestaña sí).
- Sin botón "Editar" en Parámetros: el cambio se hace desde Editar cliente → Facturación (el perfil lo
  mantiene otra rama de trabajo).

### Fase 4 — Documentos para el cliente

- **PDF de factura** con líneas e impuestos (`GET /invoices/{id}/pdf`), datos fiscales de la empresa.
- **Estado de cuenta** por rango (`GET /clients/{id}/billing/statement?from=&to=&format=pdf|xlsx`):
  saldo inicial, movimientos, saldo final, antigüedad. Reutilizar `reports/pdf_export.py` y
  `excel_export.py`.
- Guardar el PDF generado en Documentos del cliente (`client_documents`) opcionalmente.
- (Opcional, después) envío por correo/WhatsApp desde `services/notifications`.

**Estado (2026-12-10): implementada** (sin el envío por correo/WhatsApp). `services/billing_documents.py`:

- Factura PDF: datos de la empresa y del cliente, líneas guardadas con IVA, subtotal/IVA/total, pagado,
  saldo y pagos aplicados; si está anulada lo indica con el motivo. No hay numeración fiscal: el número
  es `MM-AAAA-<8 del id>` y el pie aclara que no sustituye al comprobante electrónico autorizado.
- Estado de cuenta (PDF y Excel): mismo libro que la pestaña, saldo inicial y final del rango, totales,
  anulados tachados y antigüedad de la deuda a la fecha. El Excel trae una hoja "Antigüedad".
- Endpoints: `GET /invoices/{id}/pdf`, `GET /clients/{id}/billing/invoices/{invoice_id}/pdf`,
  `GET /clients/{id}/billing/statement?date_from&date_to&format=pdf|xlsx` y
  `POST /clients/{id}/billing/documents` (guarda en Documentos del cliente, con auditoría).
- CORS expone `Content-Disposition` para que el navegador tome el nombre del archivo.
- Pestaña: menú "Exportar" (PDF, Excel, guardar en Documentos, CSV) y botón de factura PDF por fila.

### Fase 5 — Acciones de cobranza

- **Registrar abono / saldo a favor** manual y **nota de crédito** (descuento sobre una factura) en vez
  de editar el monto.
- **Recargo por mora** configurable (en Ajustes → Facturación) como línea `kind=recargo`.
- **Promesa de pago**: fecha comprometida que pospone la suspensión, visible en el resumen.
- Vincular `suspension_logs` con la factura que la causó y mostrarlo en el libro mayor.

**Estado (2026-12-10): implementada.** Migración `0026_collections`, `services/billing_collections.py`,
`models/payment_promise.py`; UI en `billing/CollectionDialogs.tsx` y Ajustes → Facturación → Cobranza.
- Abono a favor manual (solo admin): movimiento `manual`; si el cliente usa crédito automático se aplica ya.
- Nota de crédito (solo admin) sobre una factura con saldo: descuenta su saldo sin tocar el cargo original.
  Ambos se pueden anular mientras no se hayan consumido; anular o borrar la factura revierte sus notas.
- Recargo por mora (fijo o % del saldo, tras N días del vencimiento): una línea `late_fee` por factura,
  aplicada por la verificación diaria de vencimientos. Desactivado por defecto.
- Promesa de pago (fecha hasta `promise_max_days`, monto opcional): mientras está vigente la suspensión
  automática no actúa; se resuelve como cumplida (sin deuda vencida o monto pagado) o incumplida al vencer.
- `suspension_logs.invoice_id` (con backfill por el periodo del motivo); suspensiones y reactivaciones se
  muestran como eventos en el estado de cuenta, sin mover el saldo.

## 5. Orden y tamaño estimado

| Fase | Depende de | Tamaño |
|---|---|---|
| 1 Modelo contable | — | grande (migración + backfill + tocar `payments.py`, `invoices.py`, `billing_cycle.py`, `plan_change.py`) |
| 2 Endpoints | 1 | medio |
| 3 Pestaña | 2 | medio-grande |
| 4 Documentos | 1 (líneas) | medio |
| 5 Cobranza | 1, 3 | medio |

Atajo posible: hacer la Fase 3 **solo visual** sobre los endpoints actuales (resumen y libro mayor
calculados con facturas+pagos tal como están) para ver el diseño pronto, aceptando que los saldos
no reflejan pagos parciales hasta terminar la Fase 1.

## 6. Decisiones a tomar

1. ¿Se admiten pagos parciales y saldo a favor? (define si la Fase 1 es completa o mínima).
2. ¿Los impuestos se desglosan por línea o solo en el total? (hoy `fiscal_tax_rate` es global).
3. ¿Recargo por mora y promesas de pago entran en esta iteración o después?
4. ¿Estado de cuenta solo PDF o también Excel?
