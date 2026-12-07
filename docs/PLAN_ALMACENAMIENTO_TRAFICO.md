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

**Paso 1b — Retención** (solo cuando el rollup esté verificado, ver nota):
- Ajustes `traffic_raw_retention_days` y `traffic_rollup_retention_days`, junto al `maint_audit_log_retention_days` que ya existe.
- Tarea diaria que **elimina particiones enteras** (`DROP TABLE`/`DETACH`), no `DELETE`. Es instantáneo y no deja bloat.
- **Hasta que la Fase 3 esté en producción y verificada, la retención cruda debe ser larga (por ejemplo 90 días) o estar desactivada.** Purgar el crudo antes de tener rollup pierde el detalle de forma irreversible. Con valor largo se evita que el disco crezca sin límite, sin perder datos.
- Pasar a particiones **diarias o semanales** si la Fase 0 muestra particiones mensuales de más de ~50 GB: acotan lo que se borra y lo que escanea cada consulta.
- `lb_interface_samples` ya tiene retención (7 días de crudo por `DELETE` y 365 de resumen horario). Opcional: cambiar el `DELETE` por borrado de particiones (más barato y sin bloat) cuando el crudo se parta en particiones diarias/semanales. No hace falta muestrear a 60 s: la retención de 7 días ya acota su tamaño.

### Fase 2 — Índices y escritura (1–2 días) · **parcial 2026-12-07**
**Hecho:** índices compuestos + BRIN (migración `0002_traffic_indexes`, probada en PostgreSQL 15 con particiones y 200 000 filas: sube, baja y se repite sin dejar índices inválidos; construye por partición con `CONCURRENTLY`) e inserción por lotes con `executemany` en `traffic.py` y el colector (`app/services/bulk_insert.py`). `lb_traffic.py` queda con el ORM porque su lista mezcla muestras y eventos de puerto, y su volumen es bajo. **Pendiente:** cambio de PK y dejar de guardar deltas 0 (ver abajo).
- Índices por partición: `(client_id, timestamp)` y `(router_id, timestamp)`; `BRIN` sobre `timestamp` (muy barato en datos que entran ordenados). Eliminar los índices sueltos de `router_id`/`client_id`.
- Quitar el UUID aleatorio del PK: usar `(timestamp, router_id, client_id, interface_name)` como clave natural o prescindir de PK y usar `bigint identity`. Menos escritura de índice y mejor localidad.
- **Transición del esquema:** es la parte más arriesgada (reescribir tablas particionadas). No migrar en caliente: crear las particiones nuevas con el esquema nuevo y dejar expirar las antiguas. Durante la transición los lectores deben tolerar ambos esquemas (no dependen de `id`, pero hay que verificarlo en cada consulta, incluidas las de huecos y reportes).
- Insertar con `INSERT ... SELECT unnest(...)`, `executemany` o `COPY`, saltándose el ORM. Insertar por lotes en una sola transacción por tick.
- No guardar filas con delta 0 en `poll_traffic` y, en interfaces, guardar solo cuando cambia el contador o cada N ticks. El tiempo real sigue saliendo por Redis Pub/Sub. **Esto depende de la semántica de huecos definida en la Fase 3**: sin una señal de "el router respondió", un cliente sin tráfico y un hueco de datos serían indistinguibles. Antes de dejar de guardar deltas 0, definir un latido por tick y router (p. ej. una fila de heartbeat o un contador `ticks_ok` en memoria/Redis volcado al rollup).
- Las migraciones van como revisiones de Alembic (ya disponible en esta rama).

### Fase 3 — Agregados (rollups) (3–4 días) · **resuelve las lecturas**
Tablas `traffic_rollup_5m`, `traffic_rollup_1h` y `traffic_rollup_1d`, con clave `(bucket, router_id, client_id|interface)` y columnas:
- `rx_bytes`, `tx_bytes`: suma de deltas.
- `rx_rate_max`, `tx_rate_max`: máximo (se agrega bien entre buckets).
- `rx_rate_sum`, `tx_rate_sum`: suma de tasas de las muestras. **No se guarda el promedio**: no es sumable entre buckets. El promedio se calcula al leer como `rate_sum / samples`.
- `samples`: cuántas muestras (o ticks con respuesta del router, según la semántica de huecos) cubren el intervalo, para marcar huecos.

Implementación:
- Tarea Celery incremental e idempotente (`INSERT ... ON CONFLICT DO UPDATE`) con marca de agua; recalcula la última ventana abierta y las tardías. Los rollups de 1 h y 1 d se calculan desde el de 5 min, no desde el crudo.
- La API elige la fuente según el rango: crudo ≤ 6 h, 5 min ≤ 2 d, 1 h ≤ 31 d, 1 d para más. Los reportes de consumo y facturación usan el rollup diario.
- Los huecos se detectan con `samples` del rollup, sin `lag()` sobre datos crudos.
- Retención escalonada: crudo 30–45 d → 5 min 6 meses → 1 h 2 años → 1 d indefinido (valores a confirmar). **Solo se activa la retención del crudo (Fase 1b) tras verificar que las sumas del rollup coinciden con las del crudo durante un periodo de prueba y cambiar los lectores.**

### Fase 4 — Ingesta desacoplada (2–3 días, solo si la Fase 0 lo justifica)
- El colector NetFlow ya acumula en memoria y vuelca cada 5 s; mantenerlo, pero con una única escritura por lote (Fase 2).
- Si `poll_traffic` se solapa: dividirlo por router/lote en tareas de la cola `poll` (con los locks de la arquitectura por roles, ya presente), en vez de un solo tick que recorre todos los routers.
- Si una sola instancia de Postgres no aguanta la ingesta: **TimescaleDB** (hypertables, compresión columnar, agregados continuos y políticas de retención integradas) sustituiría a las fases 1 y 3. Implica cambiar la imagen de Postgres y el procedimiento de backup. **Criterio de decisión (fijar con los datos de la Fase 0):** considerarlo si la ingesta sostenida supera ~X filas/s o la partición mensual supera ~Y GB incluso tras las fases 1–3 (X e Y a definir tras medir).

### Fase 5 — Observabilidad (1 día)
Métricas Prometheus (la Fase 6 de la arquitectura por roles ya está integrada): filas insertadas/s, duración del volcado, tamaño y número de particiones, retraso del rollup, filas que expiran. Alerta si el rollup lleva más de 15 min de retraso o si falta la partición del mes siguiente.

## 4. Orden recomendado

`0 + 1a → 2 → 3 → 1b`. La 1a (sacar el DDL del tick y crear particiones por adelantado) es barata y segura, y se hace de inmediato junto con la medición. La Fase 3 es la que hace rápidas las gráficas y los reportes. La retención del crudo (1b) se activa **después** de verificar los rollups; entre tanto, una retención larga evita que el disco crezca sin límite. La Fase 4 depende de lo que muestre la Fase 0.

## 5. Dependencias y riesgos

- **Migraciones:** Alembic ya está disponible en esta rama; las fases 1–3 van como revisiones, no con `run_migrations`.
- **Datos históricos:** cambiar el PK y crear índices en tablas grandes puede bloquear. Se hace por partición (`CREATE INDEX CONCURRENTLY`) o creando las particiones nuevas con el esquema nuevo y dejando las antiguas expirar (preferido).
- **Pérdida de datos por orden:** purgar el crudo antes de tener rollups verificados es irreversible. Ver Fase 1b.
- **Semántica de huecos:** dejar de guardar deltas 0 (Fase 2) y detectar huecos con `samples` (Fase 3) deben diseñarse juntos; ver Fase 2.
- **Compatibilidad con SQLite:** los tests usan SQLite y las rutas de lectura tienen ramas por dialecto. Los rollups deben tener una versión que funcione en SQLite, o las pruebas de estas rutas se hacen contra Postgres.
- **Precisión:** una vez purgado el crudo, solo queda la resolución del rollup. Hay que fijar con negocio cuánto tiempo hace falta el detalle de 5 s (disputas de facturación, soporte).

## 6. Preguntas abiertas

1. ¿Cuántos routers y clientes activos hay, y cuánto crece hoy la base por día? (la Fase 0 lo responde).
2. ¿Sirve el diseño de `lb_interface_samples` (crudo 7 d + resumen horario 365 d) como plantilla para `traffic_samples`? Es la propuesta de la Fase 3, ajustando los plazos.
3. ¿Cuánto tiempo hay que conservar el detalle crudo y cada nivel de agregado?
4. ¿Se acepta cambiar a TimescaleDB si las medidas lo justifican (umbrales X e Y de la Fase 4), o se mantiene Postgres estándar?
