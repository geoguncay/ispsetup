# Plan: estadísticas completas por cliente

> Fecha: 2026-12-10 · Rama base: `feat/perfil-client`

## 1. Qué datos tenemos hoy

| Fuente | Tabla / origen | Granularidad | Historial | Se usa hoy en el perfil |
|---|---|---|---|---|
| Tráfico | `traffic_samples` → `traffic_client_rollups` (5 min / 1 h / 1 día) | bytes y tasas (suma, máx.) | largo (rollups) | Pestaña Tráfico: gráfica, promedio, pico, % del plan; KPI "Consumo del mes" |
| Presencia y calidad | `client_statuses` (worker `client_presence`, cada min) | online, origen, latencia, pérdida, jitter, MAC | **ninguno: se sobrescribe** | KPI "Conexión", tarjeta de red |
| Radio / CPE | `equipment_snmp_status` + `equipment_snmp_samples` | señal, ruido, CCQ, tasas TX/RX | 35 días | Panel SNMP en Equipos (gráfica de señal) |
| Facturación | `invoices`, `payments` | por factura / pago | completo | Pestaña Facturación, KPIs deuda y vencimiento |
| Suspensiones | `suspension_logs` | eventos | completo | Pestaña Suspensiones |
| Soporte | `tickets` | eventos + estado | completo | Pestaña Tickets |
| Plan | `client_plans`, `plans` | periodos | completo | Pestaña Planes |

**Hueco principal:** la presencia, latencia, pérdida y jitter solo existen como "último valor". Sin
historial no se puede calcular disponibilidad (uptime %), cortes, ni tendencias de calidad. Es lo
primero que hay que resolver.

## 2. Objetivo

Una pestaña **Estadísticas** en el perfil que responda, para cualquier periodo:

1. ¿El cliente tuvo servicio? → disponibilidad, cortes, duración.
2. ¿Con qué calidad? → latencia, pérdida, jitter, señal de la antena.
3. ¿Cómo lo usa? → consumo, horas pico, saturación del plan.
4. ¿Cómo paga? → puntualidad, días de mora, ingreso acumulado.
5. ¿Cuánto soporte cuesta? → tickets, tiempo de resolución, recurrencia.
6. Un **puntaje de salud** que resuma todo y marque clientes en riesgo.

## 3. Fases

### Fase 1 — Historial de presencia y calidad (backend, imprescindible)

- **Modelo `ClientStatusSample`** (`client_id`, `timestamp`, `online`, `latency_ms`, `packet_loss`,
  `jitter_ms`, `source`). Lo escribe `client_presence` en cada ronda, junto con la fila actual.
  Inserción masiva (`bulk_insert.py`) y particionado por mes igual que `traffic_samples`
  (`services/partitions.py`).
- **Rollups horarios y diarios** `client_status_rollups`: minutos observados, minutos en línea,
  latencia media / p95 / máx., pérdida media, jitter medio. Reutilizar el patrón idempotente de
  `traffic_rollups.py` (`ON CONFLICT DO UPDATE` + watermark).
- **Eventos de corte** `client_outages` (`started_at`, `ended_at`, `duration_seconds`, `end_reason`):
  se abre cuando un cliente ya visto pasa a offline (desde su `last_seen_at`) y se cierra al volver
  (`online`) o al suspenderlo (`suspended`). Si el router no responde, la muestra es `unknown` y el
  corte no se toca: no se culpa al cliente de la caída del nodo.
- Estados de muestra: `online` / `offline` / `suspended` / `unknown` (router sin respuesta o
  cliente nunca visto). Disponibilidad = online / (online + offline).
- Retención: muestras crudas 8 días, rollup horario 90 días, diario indefinido.
- **Implementado (2026-12-10):** `models/client_status_history.py`, `services/client_history.py`,
  `workers/client_history.py` (resumen cada 10 min, purga 03:45), migración 0023. Tabla sin
  particionar (como `equipment_snmp_samples`); particionar si el volumen lo pide.
- Migración Alembic `0023_client_status_history`. Tests en `test_client_history.py`.

### Fase 2 — Endpoint de estadísticas agregadas

`GET /clients/{id}/stats?range=7d|30d|90d|12m|custom&start=&end=` que devuelva, en una sola llamada:

- `availability`: % uptime (excluyendo suspensiones), nº de cortes, corte más largo, MTTR, lista de cortes.
- `quality`: latencia media / p95, pérdida, jitter (serie por hora o día) y comparación con el periodo anterior.
- `radio`: señal media / mínima, ruido, SNR, CCQ y tasas (desde `equipment_snmp_samples`);
  % del tiempo con señal bajo umbral (p. ej. < −75 dBm).
- `usage`: consumo total ↓/↑, promedio diario, mapa de calor día×hora (rollup 1 h),
  horas con uso ≥ 90 % del plan (saturación), percentil 95 de tasa.
- `billing`: facturado vs. pagado, % de facturas pagadas a tiempo, días medios de mora,
  ingreso acumulado (LTV), meses como cliente, método de pago más usado.
- `support`: tickets abiertos/cerrados, tiempo medio de resolución, tickets por mes, suspensiones del periodo.
- `health_score` (0–100) con el desglose de cada componente.

Servicio nuevo `services/client_stats.py` con una función por bloque (testeables por separado).

**Implementado (2026-12-10):**
- Rangos móviles 7d / 30d / 90d / 12m o `custom` (máx. 366 días); serie por hora hasta 8 días, por día después.
- Disponibilidad y calidad: resumen hasta la marca de agua + crudo desde ella; p95 global ponderado por
  pings de cada bucket; comparación con el periodo anterior desde el resumen diario.
- Uso: descarga = `rx`; mapa de calor con la zona horaria de Ajustes; saturación y picos solo en horas
  ya resumidas (el crudo no guarda máximos).
- Facturación: lee solo columnas base de facturas y pagos, para no depender del libro de pagos en
  curso (docs/PLAN_FACTURACION_CLIENTE.md). Cuando exista `paid_at` / `amount_paid`, usar esos campos
  para la puntualidad y la deuda real.
- Soporte: el tiempo de resolución es aproximado (`updated_at - created_at`; no hay `resolved_at`).
- Puntaje de salud incluido con pesos fijos (fase 4 los lleva a Ajustes).
- Sin caché de Redis: responde en < 0,1 s y el cliente Redis es asíncrono; añadirla si crece.

### Fase 3 — Pestaña "Estadísticas" en el perfil (frontend)

`frontend/src/pages/clients/profile/tabs/StatsTab.tsx`, selector de rango arriba, en secciones:

1. **Resumen**: tarjeta de salud (puntaje + semáforo + motivos), uptime %, latencia p95, señal media, puntualidad de pago.
2. **Disponibilidad**: barra de estado tipo "status page" (un bloque por día/hora, verde/ámbar/rojo/gris = suspendido) + tabla de cortes.
3. **Calidad de conexión**: gráfica de latencia con banda de jitter y pérdida como barras.
4. **Radio**: señal/ruido/SNR y CCQ (reutilizar `EquipmentSnmpPanel`/`snmpFormat.ts`).
5. **Uso**: consumo diario, mapa de calor día×hora, saturación del plan (sugiere upgrade si > X h/semana al 90 %).
6. **Pagos y soporte**: línea de facturas (a tiempo / tarde / pendiente), tickets por mes.

Seguir la skill `dataviz` para colores y formas; mismas tarjetas `Stat` que `TrafficInsights.tsx`.
Mover el KPI "Conexión" a mostrar uptime 30 d además del estado actual.

**Implementado (2026-12-10):** `frontend/src/pages/clients/profile/stats/` (StatsTab y una sección por bloque;
fechas en la zona horaria de Ajustes con `useBucketFormat`). Pendiente: el KPI "Conexión" de
`ClientKpiStrip.tsx` (archivo con cambios de facturación en curso).

### Fase 4 — Puntaje de salud y alertas

- Puntaje ponderado (configurable en Ajustes): disponibilidad 30 %, calidad 20 %, radio 20 %,
  pagos 20 %, soporte 10 %.
- Guardar el puntaje diario (`client_health_daily`) para ver tendencia y poder filtrar la lista
  de clientes por "en riesgo".
- Alertas (sin enviar mensajes todavía; solo panel / badge): señal degradándose > 5 dB en 7 días,
  uptime < 95 %, latencia p95 > umbral, MAC distinta persistente, saturación constante del plan.
- Columna opcional "Salud" y filtro en `ClientsPage.tsx`.

**Implementado (2026-12-10):**
- Configuración en `system_settings.client_health_config` (JSON; `schemas/client_health.py`, valores por
  defecto si falta): pesos, escalas 0–100 de disponibilidad/latencia/señal, señal débil, umbral de
  saturación y umbrales de alertas. `GET/PUT /settings/system/client-health` (solo admin, auditado);
  tarjeta "Salud de clientes" en Ajustes → Integraciones.
- `client_health_daily` (migración `0025_client_health`): puntaje de 30 días, nivel, desglose y alertas
  por cliente y día local. Tarea `record_client_health` cada hora (minuto 20; recalcula el día), retención
  `HEALTH_RETENTION_DAYS` = 400.
- Alertas (`services/client_health.py::compute_alerts`): corte en curso, disponibilidad 30 d, latencia p95,
  pérdida, caída de señal 24 h vs. semana anterior, señal débil, MAC distinta, horas saturadas en 7 d.
  Clientes suspendidos: sin alertas de red. `/clients/{id}/stats` añade `alerts` y `health_history`.
- Nivel `unknown` cuando no hay ningún dato de red (presencia, ping ni SNMP).
- La calidad (latencia/pérdida/jitter) se mide solo con el cliente en línea: el ping a un cliente caído o
  nunca visto daba 100 % de pérdida y mezclaba cortes con mala calidad.
- Lista de clientes: columna "Salud" (icono + puntaje + alertas) ordenable y filtro `health_level`
  (`at_risk` = atención + en riesgo, `good`, `fair`, `poor`, `unknown`, `none`).

### Fase 5 — Exportación y comparación

- Exportar estadísticas del cliente a PDF/Excel (reutilizar `services/reports/`), útil para
  responder reclamos ("su servicio tuvo 99,6 % de disponibilidad en noviembre").
- Comparar el cliente con la media de su router/sitio y de su plan (¿el problema es del cliente o del nodo?).

**Implementado (2026-12-10):**
- `GET /clients/{id}/stats/compare` (`services/client_compare.py`): mediana de los demás clientes de su
  router y de su plan (disponibilidad, latencia media, pérdida, señal, puntaje) y cuántos están mejor.
  Presencia de resúmenes por hora (por día si el periodo pasa de 90 días) más el crudo desde la marca de
  agua. Conclusiones "cliente" / "nodo" con los umbrales de Ajustes. Se compara con el router, no con el sitio.
- `GET /clients/{id}/stats/export?format=pdf|xlsx` (`services/client_stats_export.py`): resumen, alertas,
  comparación, disponibilidad por día (por mes si el periodo pasa de 92 días), cortes y radio; el Excel
  añade las series de disponibilidad, calidad y uso. Fechas en la zona horaria de Ajustes.
- Parámetro `month=AAAA-MM` (mes local) en `/stats`, `/stats/compare` y `/stats/export`; selector
  "Mes concreto…" y botones PDF / Excel en la pestaña Estadísticas.

## 4. Orden recomendado y esfuerzo

| Fase | Entrega | Esfuerzo aprox. | Depende de |
|---|---|---|---|
| 1 | Historial de presencia, rollups y cortes | 2–3 días | — |
| 2 | Endpoint `/stats` + servicio | 2 días | 1 (para disponibilidad/calidad); uso, radio, pagos y soporte ya pueden hacerse |
| 3 | Pestaña Estadísticas | 2–3 días | 2 |
| 4 | Salud y alertas | 1–2 días | 2 |
| 5 | Exportar y comparar | 1–2 días | 2 |

Se puede adelantar valor sin esperar a la Fase 1: los bloques `usage`, `radio`, `billing` y
`support` solo usan datos que ya tienen historial.

## 5. Riesgos y decisiones abiertas

- **Volumen:** 1 muestra/min por cliente ≈ 43 k filas/mes/cliente. Con 1 000 clientes son
  ~43 M filas/mes → particionado mensual y retención corta de crudos son obligatorios.
- **Falsos cortes:** si el ping se recorta por el presupuesto de 30 s por router, un cliente
  "no comprobado" no debe contarse como caído (guardar `null`, no `false`).
- **Clientes estáticos sin ARP/ping** no tienen presencia fiable: marcar su uptime como "sin datos" en vez de 0 %.
- **Umbrales** (señal, latencia, saturación) configurables en Ajustes, no fijos en el código.
