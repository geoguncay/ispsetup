# Plan de mejora: almacenamiento de tráfico

Análisis del código (2026-12-05, revisado 2026-12-06 sobre `feat/first-run-signup`, que ya incluye la arquitectura por roles y Alembic). Las cifras de volumen son **estimaciones** a partir del código, no mediciones: la Fase 0 sirve para reemplazarlas por datos reales.

## 1. Diagnóstico: cómo se guarda hoy

| Tabla | Quién escribe | Cadencia | Filas por tick |
|---|---|---|---|
| `traffic_samples` | `poll_traffic` (Celery), colector NetFlow | cada 5 s | 1 por cliente activo + hasta 20 por interfaz de cada router |
| `lb_interface_samples` | `poll_lb_interfaces` | cada 5 s | 1 por interfaz activa de cada balanceador |

- Ambas son tablas particionadas por mes (`RANGE (timestamp)`), con PK `(id uuid, timestamp)`. No hay agregados, ni retención, ni compresión.
- Solo existen los índices de una columna: `router_id` y `client_id` (`index=True`). No hay índice por `timestamp` ni compuesto.
- `lb_interface_samples` **sí tiene lectores y ya tiene rollup**: `services/load_balancer/stats.py` (endpoint de estadísticas de balanceadores) lee el crudo con `lag()`, `rollup_lb_samples` (cada 5 min) lo resume por hora en `LoadBalancerInterfaceHourly`, y `purge_old_data` borra con `DELETE` el crudo a los 7 días (`RAW_RETENTION_DAYS`) y el resumen horario a los 365. *(Corrección 2026-12-07: la versión anterior de este plan decía que nadie la leía; fue un error de búsqueda.)* Es el precedente a reutilizar en la Fase 3. `traffic_samples`, en cambio, no tiene nada de esto.

**Orden de magnitud (estimado).** Con 20 routers y 300 clientes activos por router: 6 000 filas cada 5 s ≈ 1 200 filas/s ≈ 100 M filas/día ≈ 3 000 M al mes. Con unos ~300 B por fila entre heap e índices, son decenas de GB al día. Con 5 routers y 100 clientes baja unas 40 veces, y aun así crece sin límite porque nada borra datos. El supuesto que más mueve el resultado es el número de clientes activos por router; por eso la Fase 0 va primero.

## 2. Cuellos de botella (por impacto)

1. **Sin retención.** Las particiones mensuales nunca se eliminan. Es crecimiento ilimitado de disco, de backups (el `pg_dump` ya pesó 524 MB en una prueba) y de tiempo de restauración.
2. **Las lecturas escanean muestras crudas de 5 s para cualquier rango.** Una gráfica de 30 días de un cliente agrega ~500 000 filas; la del router (`traffic_api.py`, `GROUP BY timestamp` sobre todos sus clientes) puede tocar decenas de millones. Los reportes de consumo (`reports/queries.py`) suman todo el periodo. La detección de huecos usa `lag()` sobre las filas crudas.
3. **Índices inadecuados.** Filtrar por `client_id` y rango de `timestamp` usa un índice de una columna y filtra el resto; sobre particiones grandes es lento. El PK con `uuid4` aleatorio hace que cada inserción toque páginas dispersas del índice (el `id` no lo usa ningún lector).
4. **Ruta de escritura costosa.** `bulk_save_objects` pasa por el ORM (`workers/traffic.py:403`, `workers/lb_traffic.py:331`, `services/netflow/collector.py:185`), que es lento con miles de filas por tick. `ensure_partition_exists` ejecuta DDL (`CREATE TABLE IF NOT EXISTS ... PARTITION OF`) **en cada tick de 5 s**, en tres sitios (`traffic.py:270`, `lb_traffic.py:249`, `collector.py:131`), y toma locks sobre la tabla padre. Además la función está **duplicada** en `traffic.py` y `lb_traffic.py`. Si el tick tarda más de 5 s se solapa con el siguiente.
5. **Filas de relleno.** `poll_traffic` guarda también muestras con delta 0 (clientes inactivos); el colector NetFlow ya las omite. Las interfaces se guardan en cada tick aunque no cambien.
6. **Sin observabilidad de la ingesta.** No hay métrica de filas/s, latencia de inserción, tamaño de particiones ni retraso.

## 3. Plan por fases

### Fase 0 — Medir (0,5 día) · se hace junto con el primer cambio de la Fase 1
Antes de cambiar nada, medir en la base real:
- Filas y tamaño por partición (`pg_total_relation_size`) y ritmo de crecimiento diario.
- `EXPLAIN (ANALYZE, BUFFERS)` de las tres consultas críticas: gráfica de cliente a 30 d, gráfica de router a 30 d y reporte de consumo mensual.
- Duración real de `poll_traffic` y del volcado de NetFlow (hoy solo hay logs).
- Número de routers y de clientes activos por router.

Resultado: línea base para comprobar cada fase siguiente y decidir cuánto de las fases 3–5 hace falta.

### Fase 1 — Particiones y retención (1–2 días) · **mayor ganancia con menor riesgo**

**Paso 1a — Sacar el DDL del camino caliente** (primero, sin riesgo de pérdida de datos) · **implementado 2026-12-07** en `app/services/partitions.py`:
- Una sola implementación de `ensure_partition_exists` (módulo común), usada por las dos tablas y por el colector.
- Tarea diaria (y comprobación al arrancar) que crea las particiones con **2–3 meses de margen**, en vez de comprobar en cada tick.
- Red de seguridad: en lugar de una partición `DEFAULT` (si acumulara filas de un mes, `CREATE ... PARTITION OF` de ese mes fallaría y habría que mover datos a mano), el camino de escritura conserva una verificación **memoizada por proceso**: hace DDL solo la primera vez que ve un mes y luego es una búsqueda en un set. Si la tarea diaria falla, los inserts siguen funcionando. La alerta por partición faltante queda para la Fase 5.

**Paso 1b — Retención** (solo cuando el rollup esté verificado, ver nota) · **implementado 2026-12-07** en `app/services/traffic_retention.py`, tarea diaria `purge_traffic_data` (03:30):
- Configuración por **variables de entorno** (no en `system_settings`, que habría exigido esquema, API y pantalla; queda como mejora): `TRAFFIC_RAW_RETENTION_DAYS` (**0 = nunca, valor por defecto**), `TRAFFIC_ROLLUP_5M_RETENTION_DAYS` (180) y `TRAFFIC_ROLLUP_1H_RETENTION_DAYS` (730).
- Crudo: `DROP TABLE` de particiones mensuales completas de `traffic_samples` y `router_poll_ticks`, con `lock_timeout` de 5 s para no bloquear la ingesta (si falla, se reintenta al día siguiente). Retención efectiva = N días + hasta 1 mes. Mínimo 7 días.
- **Protecciones:** no se elimina nada si `TRAFFIC_ROLLUP_READS` está apagado, ni si las marcas de agua de 5 min y 1 h no cubren todo el mes, ni el mes en curso o futuros. Las omitidas quedan en el log con su motivo.
- Agregados: `DELETE` por ventanas de un día, idempotente.
- **Huecos tras purgar el crudo:** antes del mes más antiguo conservado, los huecos de un cliente se calculan con la cobertura del router en los agregados de 5 min (bucket cubierto = al menos 30 de 60 ticks; resolución de 5 min), en lugar de marcar todo el tramo como hueco.
- Probado en PostgreSQL 15: elimina solo las particiones vencidas y cubiertas, conserva las demás y una segunda pasada no hace nada.

- Ajustes `traffic_raw_retention_days` y `traffic_rollup_retention_days`, junto al `maint_audit_log_retention_days` que ya existe.
- Tarea diaria que **elimina particiones enteras** (`DROP TABLE`/`DETACH`), no `DELETE`. Es instantáneo y no deja bloat.
- **Hasta que la Fase 3 esté en producción y verificada, la retención cruda debe ser larga (por ejemplo 90 días) o estar desactivada.** Purgar el crudo antes de tener rollup pierde el detalle de forma irreversible. Con valor largo se evita que el disco crezca sin límite, sin perder datos.
- Pasar a particiones **diarias o semanales** si la Fase 0 muestra particiones mensuales de más de ~50 GB: acotan lo que se borra y lo que escanea cada consulta.
- `lb_interface_samples` ya tiene retención (7 días de crudo por `DELETE` y 365 de resumen horario). Opcional: cambiar el `DELETE` por borrado de particiones (más barato y sin bloat) cuando el crudo se parta en particiones diarias/semanales. No hace falta muestrear a 60 s: la retención de 7 días ya acota su tamaño.

### Fase 2 — Índices y escritura (1–2 días) · **parcial 2026-12-07**
**Hecho:** índices compuestos + BRIN (migración `0002_traffic_indexes`, probada en PostgreSQL 15 con particiones y 200 000 filas: sube, baja y se repite sin dejar índices inválidos; construye por partición con `CONCURRENTLY`) e inserción por lotes con `executemany` en `traffic.py` y el colector (`app/services/bulk_insert.py`). `lb_traffic.py` queda con el ORM porque su lista mezcla muestras y eventos de puerto, y su volumen es bajo. **Pendiente:** cambio de PK y dejar de guardar deltas 0 (ver abajo).
- Índices por partición: `(client_id, timestamp)` y `(router_id, timestamp)`; `BRIN` sobre `timestamp` (muy barato en datos que entran ordenados). Eliminar los índices sueltos de `router_id`/`client_id`.
- **Quitar el UUID aleatorio del PK · hecho 2026-12-07** (migración `0006_traffic_samples_no_pk`): se elimina la PK y la columna `id` de `traffic_samples` (una tabla particionada puede carecer de PK; ninguna consulta usaba `id`). El modelo conserva una clave lógica solo para el mapper. **Corrección al plan:** el esquema por partición no puede diferir del padre en PostgreSQL, así que «crear particiones nuevas con el esquema nuevo y dejar expirar las antiguas» no es posible; `DROP CONSTRAINT` y `DROP COLUMN` sobre el padre son operaciones de catálogo (sin reescribir datos) con un lock exclusivo muy breve (`lock_timeout` 15 s; si falla, se repite). Probado en PostgreSQL 15: sobre 200 000 filas existentes (intactas), inserción posterior por lotes, downgrade/upgrade repetidos y base nueva desde cero. **No medí** la ganancia de espacio/escritura (la base de prueba no es representativa). `lb_interface_samples` conserva su PK (volumen bajo, retención de 7 días).
- **Transición del esquema:** es la parte más arriesgada (reescribir tablas particionadas). No migrar en caliente: crear las particiones nuevas con el esquema nuevo y dejar expirar las antiguas. Durante la transición los lectores deben tolerar ambos esquemas (no dependen de `id`, pero hay que verificarlo en cada consulta, incluidas las de huecos y reportes).
- Insertar con `INSERT ... SELECT unnest(...)`, `executemany` o `COPY`, saltándose el ORM. Insertar por lotes en una sola transacción por tick.
- No guardar filas con delta 0 en `poll_traffic`: **condicionado al latido y a la proporción medida** (ver sección 4). **Sigue sin hacerse a propósito:** el reporte de la Fase 0 ahora calcula la proporción solo sobre filas de clientes (antes contaba contadores acumulados en 0 y mezclaba interfaces, por lo que la cifra del 13 % no era válida) y recomienda actuar si supera el 30 %. Requiere además rellenar con ceros las gráficas de tasa del crudo y revisar el frontend. El tiempo real sigue saliendo por Redis Pub/Sub. Guardar interfaces solo cuando cambian se descarta (ver 4.6).
- Las migraciones van como revisiones de Alembic (ya disponible en esta rama).

### Fase 3 — Agregados (rollups) (3–4 días) · **resuelve las lecturas**
**Estado (2026-12-07): implementada, con la lectura detrás de una bandera apagada.** Lo hecho y las diferencias con el diseño de abajo:
- Dos tablas con `resolution` (300 / 3600 s) en la PK, en lugar de tres tablas por resolución: `traffic_client_rollups` y `traffic_router_rollups` (suma de los clientes de un router + `ticks_ok` y `ticks_with_data`), más `traffic_rollup_state` (marcas de agua). Migración `0004_traffic_rollups`. No se particionan todavía.
- **Nivel de 1 día · implementado 2026-12-07** (`resolution = 86400`, migración `0005_rollup_daily`: `resolution` pasa de SMALLINT a INTEGER). Se calcula desde el de 1 h (marca `1d`, ventanas de 60 días, solape de 1 día). **Decisión de zona horaria:** el día es de hora local con desfase *fijo* `TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES` (0 = UTC; Ecuador = -300), en horas completas; no se usa `loc_timezone` porque un cambio de zona o un horario de verano dejaría días de 23/25 h mezclados con los ya guardados. Cambiar el desfase exige borrar `resolution = 86400` y la marca `1d` y recalcular. Lo usan los totales exactos de reportes (`segments` con un tramo diario) y el historial de cliente de más de 90 días; las horas del día y la gráfica de router siguen en 1 h. Retención: `TRAFFIC_ROLLUP_1D_RETENTION_DAYS` (0 = siempre) y la purga de 1 h exige que el diario ya cubra lo que borra.
- No se agregan las filas de interfaces (`client_id` nulo): ningún lector las usa.
- Tarea `rollup_traffic` cada 5 min (cola `default`): idempotente, con solapamiento de 10 min / 1 h y reanudable si se agota el presupuesto de tiempo. Primer backfill: 200 000 filas en ~3 s en PostgreSQL local.
- Lectura: los lectores combinan buckets calculados + crudo posterior a la marca de agua, así no hay desfase. **Se activa con `TRAFFIC_ROLLUP_READS=true`** y solo después de que `python -m scripts.verify_traffic_rollups` dé OK durante un periodo de prueba. Cubre: historial de cliente (> 6 h), gráfica de router (24 h, 7 d, 30 d) y el reporte de consumo (totales exactos: horas completas desde 1 h, 5 min en los bordes, crudo en lo último).
- Diferencia conocida: las horas pico del reporte de consumo salen en UTC; el camino anterior usaba la zona de sesión de la base.

Tablas `traffic_rollup_5m`, `traffic_rollup_1h` y `traffic_rollup_1d`, con clave `(bucket, router_id, client_id|interface)` y columnas:
- `rx_bytes`, `tx_bytes`: suma de deltas.
- `rx_rate_max`, `tx_rate_max`: máximo (se agrega bien entre buckets).
- `rx_rate_sum`, `tx_rate_sum`: suma de tasas de las muestras. **No se guarda el promedio**: no es sumable entre buckets. El promedio se calcula al leer como `rate_sum / ticks_ok` (los ticks sin fila cuentan como tasa 0).
- `ticks_ok`: ticks del router con `ok = true` en el intervalo (del latido, sección 4), para marcar huecos.

Implementación:
- Tarea Celery incremental e idempotente (`INSERT ... ON CONFLICT DO UPDATE`) con marca de agua; recalcula la última ventana abierta y las tardías. Los rollups de 1 h y 1 d se calculan desde el de 5 min, no desde el crudo.
- La API elige la fuente según el rango: crudo ≤ 6 h, 5 min ≤ 2 d, 1 h ≤ 31 d, 1 d para más. Los reportes de consumo y facturación usan el rollup diario.
- Los huecos se detectan con `ticks_ok` del rollup (y `router_poll_ticks` en el detalle), sin `lag()` sobre las muestras de cada cliente.
- Retención escalonada: crudo 30–45 d → 5 min 6 meses → 1 h 2 años → 1 d indefinido (valores a confirmar). **Solo se activa la retención del crudo (Fase 1b) tras verificar que las sumas del rollup coinciden con las del crudo durante un periodo de prueba y cambiar los lectores.**

### Fase 4 — Ingesta desacoplada (2–3 días, solo si la Fase 0 lo justifica)
- El colector NetFlow ya acumula en memoria y vuelca cada 5 s; mantenerlo, pero con una única escritura por lote (Fase 2).
- Si `poll_traffic` se solapa: dividirlo por router/lote en tareas de la cola `poll` (con los locks de la arquitectura por roles, ya presente), en vez de un solo tick que recorre todos los routers.
- Si una sola instancia de Postgres no aguanta la ingesta: **TimescaleDB** (hypertables, compresión columnar, agregados continuos y políticas de retención integradas) sustituiría a las fases 1 y 3. Implica cambiar la imagen de Postgres y el procedimiento de backup. **Criterio de decisión · valores de partida fijados 2026-12-07** (juicio mío, sin medición de producción; `python -m scripts.traffic_storage_report` los evalúa en la sección «Criterios de decisión»): (1) ingesta sostenida de clientes > 5 000 filas/s (un Postgres con lotes aguanta más; es margen para replantear, no un límite duro), y/o (2) crudo retenido (filas/día × bytes/fila × días de retención, 45 si no hay) > 300 GB, que es donde la compresión de TimescaleDB empieza a compensar el cambio de imagen y de backup. También: duración de `poll_traffic` cercana al intervalo de 5 s en los logs. **No se implementa nada de la Fase 4 hasta que el reporte, en producción, supere alguno de estos umbrales.**

### Fase 5 — Observabilidad (1 día)
Métricas Prometheus (la Fase 6 de la arquitectura por roles ya está integrada): filas insertadas/s, duración del volcado, tamaño y número de particiones, retraso del rollup, filas que expiran. Alerta si el rollup lleva más de 15 min de retraso o si falta la partición del mes siguiente.

**Implementado 2026-12-07** (`app/services/traffic_metrics.py`, `app/core/metrics.py`; alertas en `docs/prometheus_traffic_alerts.yml`). Se respeta el patrón existente de métricas calculadas al hacer scrape, sin contadores por proceso: `poll_traffic` y el colector NetFlow acumulan contadores en un hash de Redis (`metrics:traffic:{poll|netflow}`, mejor esfuerzo: un fallo de Redis no interrumpe el volcado) y el estado de la base (retraso de rollups, nº y tamaño de particiones, mes siguiente presente, particiones vencidas por purgar) se consulta con caché de 60 s. Métricas: `isp_traffic_ingest_{rows,ticks,failed_ticks,flushes,flush_seconds}_total{source}`, `isp_traffic_last_ingest_timestamp_seconds`, `isp_traffic_rollup_lag_seconds`, `isp_traffic_partitions`, `isp_traffic_partition_bytes`, `isp_traffic_next_partition_present`, `isp_traffic_expired_partitions_pending`, `isp_traffic_db_scrape_ok`. Probado: la consulta de estado contra PostgreSQL 15 y los contadores con Redis simulado; **no** contra un Redis real ni con un Prometheus real (en este entorno no hay Redis). Pendiente: filas/s por router, tamaño de los rollups y un panel de Grafana.

## 4. Diseño del latido (heartbeat) de sondeo

Estado (2026-12-07): **implementado** (tabla `router_poll_ticks`, migración `0003_router_poll_ticks`, `PollResult` en `sync_poll_router`, latido en `poll_traffic`, marca de NetFlow en el colector, huecos de cliente desde los ticks). Probado en PostgreSQL 15: migración sobre base existente, repetida y desde cero, y la consulta de huecos con `lag()`. Es requisito de dos cosas del plan: dejar de guardar filas con delta 0 (Fase 2) y detectar huecos con rollups (Fase 3).

**Desviaciones respecto al diseño inicial:**
- `flow_ok` se marca con **cualquier datagrama NetFlow** del router (clave `netflow:seen:{router_id}`, TTL 30 s), no solo con flujos de clientes mapeados: un router sano pero en silencio no genera falsos huecos.
- Los huecos se leen de forma **híbrida**: antes del primer tick del router se sigue usando las filas del propio cliente (no hay latido histórico); desde ahí, los ticks. El inicio se recorta al `created_at` del cliente.
- **Aún no hecho:** rellenar con 0 en las gráficas de tasa en crudo, y dejar de guardar deltas 0 (sección 4.5). Un fallo solo en interfaces no marca `ok = false` (solo guarda `error = interfaces`).

### 4.1 Problema (verificado en el código)
- Hoy un hueco se define por **ausencia de filas del cliente**: `_find_client_traffic_gaps` (`api/traffic_api.py`) marca hueco todo intervalo de más de 15 s sin muestras de ese cliente. Funciona solo porque `poll_traffic` guarda una fila por cliente en cada tick aunque el delta sea 0.
- Si se dejan de guardar los deltas 0, un cliente inactivo aparecería como un hueco permanente.
- **Ya ocurre en routers `traffic_flow`:** el colector NetFlow omite los deltas 0, así que un cliente sin tráfico durante 15 s se muestra hoy como hueco. El latido corrige también eso.
- `sync_poll_router` **traga los errores**: si falla la conexión devuelve `[], []`, y si falla la consulta de colas o interfaces solo hace `logger.error`. `poll_traffic` no puede distinguir «el router falló» de «el router no tenía nada»; solo los timeouts llegan como excepción.
- Las filas de interfaces no sirven de latido: solo se guardan las interfaces en estado `running` y no deshabilitadas, hasta 20; un router sin ninguna no deja rastro, y dependería de un detalle que la Fase 2 quiere optimizar.

### 4.2 Decisión: una fila por router y por tick en `router_poll_ticks`
Tabla nueva, particionada por mes con el mismo mecanismo (`app/services/partitions.py`, se añade a `PARTITIONED_TABLES`):

| Columna | Tipo | Significado |
|---|---|---|
| `timestamp` | timestamptz | el mismo `now` del tick que usan las filas de muestras |
| `router_id` | uuid | |
| `ok` | bool | el sondeo por API terminó y devolvió datos |
| `flow_ok` | bool, NULL | solo routers `traffic_flow`: el colector vio flujos de ese router en los últimos 30 s. NULL en modo colas |
| `duration_ms` | int, NULL | duración del sondeo (alimenta la observabilidad de la Fase 5) |
| `error` | varchar(40), NULL | `timeout`, `connect`, `queues`, `interfaces`, … |

PK `(timestamp, router_id)`; sin UUID aleatorio. Índice `(router_id, timestamp)`.

**Volumen:** 1 fila por router por tick → 20 routers ≈ 4 filas/s ≈ 0,3 % de la ingesta estimada de `traffic_samples`.

**Semántica:** un cliente tiene **cobertura** en el instante *t* si su router tiene un tick con `ok = true` (y `flow_ok IS NOT FALSE`) en *t*. Con cobertura y sin fila del cliente, el tráfico fue 0. **Sin tick o con `ok = false`, es un hueco.** La ausencia total de ticks (worker caído, tick caducado por `expires=5`) también cuenta como hueco, lo cual es correcto.

### 4.3 Cambios necesarios
1. `sync_poll_router` devuelve un resultado explícito (`ok`, `error`, `duration_ms`) además de las listas. `ok = false` si falla la conexión o **falla la consulta de colas** (en modo colas); un fallo solo en interfaces no invalida la cobertura de clientes. Los timeouts y excepciones de `gather` también generan `ok = false`.
2. `poll_traffic` añade la fila del tick de **cada router activo, incluso si falló**, en la misma `bulk_insert`/commit que las muestras: ambas cosas se guardan o ninguna.
3. Colector NetFlow: escribe en Redis una clave `netflow:seen:{router_id}` (TTL 30 s) en cada volcado con datos; `poll_traffic` la lee para rellenar `flow_ok`. Si Redis no responde, `flow_ok` queda NULL (no se afirma nada).
4. Lectores:
   - Huecos de cliente: pasar de `lag()` sobre las muestras del cliente a las **ausencias de cobertura del router** en `router_poll_ticks` (mismo umbral de 15 s). Limitar el inicio al `created_at` del cliente para no mostrar un hueco antes de que existiera (hoy ese tramo ya se marca como hueco).
   - Gráficas de tasa en crudo (≤ 6 h): con cobertura y sin fila, el punto es **0**; hay que rellenarlo en el servidor o en el frontend, o la línea unirá los puntos vecinos en lugar de caer a 0. Verificar el frontend antes de dejar de guardar deltas 0.
5. Rollup (Fase 3): `samples` pasa a ser **`ticks_ok`** del router en el intervalo (esperado: 60 por cada 5 min). Un intervalo con `ticks_ok` muy por debajo del esperado es un hueco total o parcial. Los bytes siguen siendo la suma de deltas; ausencia de fila = 0.
6. Retención: la misma que el crudo de `traffic_samples`; el rollup conserva `ticks_ok`.

### 4.4 Efectos que ya existen y hay que conocer
- Tras un corte, el primer delta de cada cliente es la **diferencia acumulada** de los contadores del router durante todo el corte (se calcula contra el valor guardado en Redis), así que ese tick concentra el volumen del hueco. Es correcto para totales y facturación, pero la gráfica de tasa muestra un pico. Si Redis pierde el valor previo, el delta es 0 y ese volumen se pierde. El latido no cambia esto; conviene que el rollup lo marque.
- El latido no resuelve el hueco *dentro* de un router sano (por ejemplo, un cliente cuya cola no existe); eso se sigue tratando como ausencia de datos del cliente.

### 4.5 Condición para dejar de guardar deltas 0
El latido tiene valor propio (arregla los huecos en NetFlow y da latencia/fallos de sondeo), pero **dejar de guardar deltas 0 solo compensa si hay muchos**. El informe de la Fase 0 ya imprime la proporción de filas con delta 0 en la última hora. Regla: si es **menos del 30 %**, no se deja de guardarlas (el ahorro no justifica tocar los lectores); si es mayor, se activa tras tener el latido en producción y los lectores adaptados.

### 4.6 Descartado
- **Usar las filas de interfaces como latido:** frágil (ver 4.1). Además, guardar interfaces solo cuando cambian el contador ahorra poco: son hasta 20 filas por router frente a cientos de clientes, y los contadores casi siempre cambian. Se retira ese punto de la Fase 2.
- **Latido solo en Redis:** se pierde con un reinicio de Redis, y los rollups y reportes necesitan el dato en la base.
- **Partición `DEFAULT` o fila por cliente con marca de hueco:** vuelve a escribir una fila por cliente, que es justo lo que se quiere evitar.

## 5. Orden recomendado

`0 + 1a → 2 → 3 → 1b`. La 1a (sacar el DDL del tick y crear particiones por adelantado) es barata y segura, y se hace de inmediato junto con la medición. La Fase 3 es la que hace rápidas las gráficas y los reportes. La retención del crudo (1b) se activa **después** de verificar los rollups; entre tanto, una retención larga evita que el disco crezca sin límite. La Fase 4 depende de lo que muestre la Fase 0.

## 6. Dependencias y riesgos

- **Migraciones:** Alembic ya está disponible en esta rama; las fases 1–3 van como revisiones, no con `run_migrations`.
- **Datos históricos:** cambiar el PK y crear índices en tablas grandes puede bloquear. Se hace por partición (`CREATE INDEX CONCURRENTLY`) o creando las particiones nuevas con el esquema nuevo y dejando las antiguas expirar (preferido).
- **Pérdida de datos por orden:** purgar el crudo antes de tener rollups verificados es irreversible. Ver Fase 1b.
- **Semántica de huecos:** dejar de guardar deltas 0 (Fase 2) y detectar huecos con `ticks_ok` (Fase 3) dependen del latido; ver sección 4.
- **Compatibilidad con SQLite:** los tests usan SQLite y las rutas de lectura tienen ramas por dialecto. Los rollups deben tener una versión que funcione en SQLite, o las pruebas de estas rutas se hacen contra Postgres.
- **Precisión:** una vez purgado el crudo, solo queda la resolución del rollup. Hay que fijar con negocio cuánto tiempo hace falta el detalle de 5 s (disputas de facturación, soporte).

## 7. Preguntas abiertas

1. ¿Cuántos routers y clientes activos hay, y cuánto crece hoy la base por día? (la Fase 0 lo responde).
2. ¿Sirve el diseño de `lb_interface_samples` (crudo 7 d + resumen horario 365 d) como plantilla para `traffic_samples`? Es la propuesta de la Fase 3, ajustando los plazos.
3. ¿Cuánto tiempo hay que conservar el detalle crudo y cada nivel de agregado?
4. ¿Se acepta cambiar a TimescaleDB si las medidas lo justifican (umbrales X e Y de la Fase 4), o se mantiene Postgres estándar?
