# Plan: monolito ejecutado en múltiples roles

Fecha: 2026-12-04 · Rama: `balanceador-y-equipos`

## 1. Objetivo

Mantener **una sola base de código** (`backend/app`) y una sola imagen Docker, pero arrancarla en **roles** distintos (`APP_ROLE`), cada uno con su proceso, escalado y límites de recursos propios. Hoy ya hay un embrión de esto (api, celery-worker, celery-beat, netflow-collector); falta formalizarlo y corregir los acoplamientos que impiden escalar cada rol por separado.

## 2. Estado actual (hallazgos)

| Rol de facto | Cómo corre hoy | Observaciones |
|---|---|---|
| API HTTP + WebSocket | `uvicorn` (dev) / `gunicorn -w 2` (prod) | Importa todos los routers; WS de tráfico se suscribe a Redis pub/sub (bien desacoplado). |
| Worker Celery | un solo worker, `--concurrency=2`, **una única cola** | Mezcla tareas de naturaleza muy distinta (ver abajo). |
| Beat | contenedor aparte con `PersistentScheduler` en archivo | Debe ser singleton: correcto, pero sin protección si alguien levanta dos. |
| Colector NetFlow | `python -m app.services.netflow.collector` (UDP 2055) | Ya es un rol independiente. |
| Frontend | Vite dev server; en prod nginx sirve el build | `nginx.conf` solo tiene upstream `api`. |

### Problemas que bloquean la separación

1. **Todo corre en una cola.** `poll_traffic` y `poll_lb_interfaces` (cada 5 s, 424 y 373 líneas) y los health checks (30 s) comparten las 2 slots de concurrencia con `generate_monthly_invoices`, suspensiones y reportes. Un router lento (timeout 10 s × intentos) puede retrasar facturación o suspensiones, y al revés.
2. **Sondeo con `asyncio.run()` dentro de tareas Celery síncronas.** Funciona, pero `router_pool.connect_to` es **síncrono** (librouteros bloquea) mientras que los semáforos del pool son `asyncio` y no se usan en `connect_to`. `MAX_CONNECTIONS_PER_GATEWAY` **no se aplica realmente**, y las "tareas async" bloquean el event loop en cada llamada. El límite por router es en la práctica cero.
3. **Sin idempotencia ni exclusión entre ejecuciones.** Un `poll_traffic` cada 5 s sin lock: si un tick dura >5 s se acumulan y se solapan (dos ticks escribiendo muestras duplicadas y calculando deltas de contadores con estado en Redis). No hay `pg_advisory_lock` ni `redis lock`.
4. **Migraciones en el arranque de la API** (`main.py` lifespan, solo `development`, con `create_all` + `run_migrations` de ~900 líneas de SQL idempotente). Con varios procesos arrancando a la vez hay carrera (el propio comentario documenta un deadlock previo con un worker). En producción el comentario dice "usar alembic" pero **no hay Alembic**: producción no tendría ruta de migración.
5. **Seed y migraciones atadas al rol API.** Cualquier rol nuevo que toque la BD asume que otro ya migró.
6. **Estado en disco local:** `static/uploads` (avatares, logos) y `backups/` viven en el sistema de archivos del contenedor API. Con más de una réplica de API se rompen.
7. **Fuga de capas:** los routers de la API llaman directamente a `router_pool` (`routers_api.py`, `load_balancers_api.py`): la API HTTP abre sockets RouterOS en el hilo de la petición. Pone al rol API en el camino crítico de la conectividad con los equipos.
8. **Configuración:** un único `Settings` obliga a todos los roles a tener `FERNET_KEY`, `SECRET_KEY`, Twilio, etc. aunque no los necesiten. `ADMIN_SEED_PASSWORD` tiene un valor por defecto real en `config.py` (riesgo, independiente del tema de roles). `.env` está en el directorio y `.env.example` documenta cosas no usadas.
9. **Redis cumple tres funciones** (broker Celery, resultados, caché de salud/tráfico, pub/sub en vivo, refresh tokens) en la misma DB 0. Una purga o saturación de un uso afecta a los demás.
10. **Dependencias transitivas sin fijar** (detectado en la prueba de Fase 1): `requirements.txt` no es un lock; un rebuild instaló `kombu 5.7`, incompatible con `redis==5.0.4`, y rompió worker y beat. Se fijó `kombu==5.3.7`; falta generar un lock completo (pip-compile/uv) — candidato a Fase 6 o antes.
11. **Sin observabilidad por rol:** solo `/api/health` y logs a stdout; no hay healthcheck de worker/beat/collector ni métricas.

## 3. Roles objetivo

Una imagen, un entrypoint: `python -m app.run <rol>` (o `APP_ROLE=<rol>`).

| Rol | Proceso | Escala | Responsabilidad |
|---|---|---|---|
| `api` | gunicorn + uvicorn workers | horizontal (stateless) | REST + WebSocket. **No** habla RouterOS directamente salvo acciones puntuales vía cola/RPC. |
| `worker-default` | Celery, cola `default` | horizontal | Facturación, suspensiones, reportes pesados, notificaciones (Twilio), backups. |
| `worker-poll` | Celery, cola `poll`, pool `gevent`/`threads` | horizontal con sharding por router | Health checks y sondeo de tráfico/interfaces; única parte que mantiene conexiones a equipos. |
| `worker-device` | Celery, cola `device` | horizontal | Acciones disparadas por usuarios sobre equipos (aplicar scripts de balanceador, sincronizar colas, PPPoE). Alta prioridad, baja latencia. |
| `scheduler` | Celery beat (o `redbeat`) | **singleton** con lock | Solo programa tareas. |
| `collector` | NetFlow UDP | vertical / 1 por puerto | Ya existe; añadirle healthcheck y reintento de Redis. |
| `migrator` | job one-shot | n/a | Migra BD y siembra antes de levantar el resto. |
| `web` | nginx | n/a | Sirve build del frontend + proxy a `api`, con `proxy_set_header Upgrade` para WS. |

Colas y ruteo (`task_routes` en `celery_app.py`):

- `poll`: `health_check.*`, `lb_health.*`, `traffic.poll_traffic`, `lb_traffic.poll_lb_interfaces`, `lb_traffic.rollup_lb_samples`
- `default`: `billing.*`, `suspension.*`
- `device`: nuevas tareas para operaciones interactivas sobre equipos

## 4. Fases

Cada fase es desplegable por sí sola y no rompe la anterior.

### Fase 0 — Red de seguridad (1–2 días) — ✅ hecha 2026-12-04
- Ejecutar la suite actual (`backend/tests`) y dejarla en verde como línea base; añadir CI mínimo (ruff + pytest).
- Añadir test de humo por rol (importa el módulo y valida que el `celery_app` registra las tareas esperadas).
- Retirar el default de `ADMIN_SEED_PASSWORD` (hecho; la contraseña antigua sigue en el historial de git: rotarla si se usó en algún entorno real) de `config.py` y revisar que `.env` no esté versionado (`.gitignore` ya lo ignora; verificar historial).

### Fase 1 — Entrypoint y configuración por rol (2 días) — ✅ hecha 2026-12-04 (probada en vivo: migrate, api, worker, beat y collector operativos)
- `app/run.py` con subcomandos `api | worker | beat | collector | migrate`.
- Dividir `Settings` en base + mixins por rol (`FERNET_KEY` obligatorio solo donde se descifran credenciales; Twilio solo en worker-default).
- `docker-compose`: un servicio por rol sobre la misma imagen, con `healthcheck` propio, `profiles` para desactivar roles en desarrollo.

### Fase 2 — Migraciones fuera de la API (3–5 días) — ✅ hecha 2026-12-04
- Introducir **Alembic**: generar baseline desde el esquema actual y convertir progresivamente los bloques de `run_migrations` en revisiones.
- Rol `migrator` (one-shot) con `pg_advisory_lock`; los demás servicios `depends_on: migrator: service_completed_successfully`.
- Quitar `create_all`, `run_migrations` y `run_seed` del `lifespan` de la API (seed pasa al `migrator`). Hecho: la API solo avisa en el log si el esquema no está al día.
- Implementación: `backend/alembic/` con baseline `0001_baseline` (ejecuta una vez el esquema heredado, idempotente); `app/core/migrations.py` con `pg_advisory_lock`. **Cambios de esquema nuevos: `alembic revision -m "..."` encadenada al baseline; no agregar más a `run_migrations`.**

### Fase 3 — Colas y aislamiento de cargas (2–3 días) — ✅ hecha 2026-12-04
- `task_routes` + tres workers (`default`, `poll`, `device`) con concurrencia y límites de memoria distintos.
- `task_acks_late`, `worker_prefetch_multiplier=1`, `task_time_limit`/`soft_time_limit` por familia; `expires` en tareas periódicas de 5 s para que un backlog se descarte en vez de acumularse.
- Lock por tarea (`redis` `SET NX EX`) en `poll_traffic`, `poll_lb_interfaces` y health checks para evitar solapamiento.
- Implementación: `app/workers/policy.py` (fuente única de cola/límites/expires), `app/workers/locks.py` (`@single_instance`, aplicado a las 10 tareas periódicas). Colas `poll` y `default` con un worker cada una en el compose; la cola `device` está declarada pero sin worker hasta la Fase 4 (aún no hay tareas).

### Fase 4 — Pool de equipos real (3–4 días) — ✅ hecha 2026-12-04 (alcance ajustado)
- Reescribir `router_pool` con concurrencia efectiva por equipo (semáforo de hilos o `asyncio.to_thread`), circuit-breaker (tras N fallos, el equipo se marca *down* y se sondea con backoff) y métricas.
- Ajuste de alcance: los endpoints de la API son `def` síncronos (ya corren en el threadpool, no bloquean el event loop) y los ~60 usos de RouterOS pasan por `router_pool.connect_to`. Se mejoró ese punto único en vez de encolar las llamadas en `device`: el semáforo con timeout y el breaker acotan los hilos que la API puede gastar en un equipo caído. La cola `device` sigue reservada por si aparecen operaciones largas (aplicar scripts de balanceador).
- Implementación: `router_pool.py` (semáforo de hilos por equipo `ip:puerto`, `RouterBusyError`), `circuit_breaker.py` (estado en Redis compartido por todos los roles; abre tras 3 fallos, backoff 10→60 s, una sola sonda en semiabierto, fail-open si Redis cae). Pruebas de conexión del usuario y health checks usan `bypass_breaker=True` (son quienes detectan la recuperación).
- Sharding opcional: el worker `poll` toma un subconjunto de equipos por `hash(router_id) % N` para escalar a miles de routers.

### Fase 5 — Estado compartido (2–3 días) — ✅ hecha 2026-12-04 (almacenamiento local; S3 queda como extensión)
- `static/uploads` detrás de `app/core/storage.py` (`save_image`/`delete_by_url`, con `UPLOAD_DIR` configurable y borrado seguro dentro de esa carpeta). Backend local; con varias réplicas de la API `UPLOAD_DIR` debe ser un volumen compartido. Pasar a S3/MinIO = cambiar solo ese módulo (las URLs `/static/uploads/...` guardadas en BD no cambian). No se montó volumen en el compose de desarrollo para no tapar los archivos ya subidos en `backend/static/uploads`.
- Backups: el volcado corre en `worker-default` (`app/services/backup.py` + tarea `app.workers.backup.run_backup`); la API encola y espera el resultado, así el botón sigue siendo síncrono. Se descubrió que el backup manual **no funcionaba en el contenedor** (faltaba `pg_dump`); la imagen ahora incluye `postgresql-client-16` (mismo mayor que el servidor). Carpeta `./backups` montada en el worker. Destino externo (S3/rsync) sigue pendiente.
- Redis: separar DBs (`/0` broker, `/1` caché+pub/sub, `/2` sesiones) o instancias; documentar `maxmemory-policy` adecuada para cada una (broker no debe evictar).

### Fase 6 — Observabilidad y producción — ✅ hecha 2026-12-05 (métricas por router y TLS quedan como extensión)
- Logs JSON (`app/core/logging_config.py`) con `role`, `task_id` y `task_name`; JSON por defecto en producción (`LOG_FORMAT`, `LOG_LEVEL`). Lo configuran `app.run`, la API, Celery (`setup_logging`) y el colector.
- API: `/api/health` (liveness), `/api/ready` (BD + esquema al día + Redis; 503 si falla) y `/api/metrics` (Prometheus: longitud de colas, circuitos de routers abiertos, Redis arriba). nginx oculta `/api/metrics` hacia fuera; `/api/docs`, `/redoc` y `openapi.json` se desactivan con `ENVIRONMENT=production`.
- Salud: workers con `celery inspect ping`; el colector toca `HEARTBEAT_FILE` en cada vaciado y su healthcheck vigila ese archivo.
- Imagen `production`: usuario no root (uid 10001), directorios con estado creados con el dueño correcto, `.dockerignore`. `docker-compose.prod.yml`: un servicio por rol, solo `web:80` y el UDP del colector publicados, volúmenes con nombre. `nginx/nginx.conf`: WebSocket, timeout largo para el respaldo, cabeceras de seguridad.
- Pendiente: métricas de duración de sondeo por router, TLS en nginx, lock de dependencias.

## 5. Riesgos y decisiones abiertas

1. **¿Dónde se despliega?** Un solo host con Docker Compose vs. varios nodos. Cambia el peso de Fases 4–5 (el sharding y el almacenamiento externo solo importan con varios nodos).
2. **Alcance de Alembic:** baseline limpio vs. reconstruir historia. Recomiendo baseline + revisiones nuevas; los bloques antiguos se mantienen solo hasta que todas las instalaciones superen el baseline.
3. **Conectividad a routers (ZeroTier/VPN):** los workers `poll` y `device` necesitan alcanzar la red de los equipos; si en el futuro se separan por sitio, los roles `poll` pasarían a ser **agentes remotos** (siguiente evolución natural, no incluida aquí).
4. **Contadores de tráfico con estado en Redis:** al repartir `poll` entre procesos, cada equipo debe ser atendido siempre por el mismo shard o los deltas se corrompen. Resolver con locks por router o sharding determinista antes de escalar.

## 6. Orden recomendado

`0 → 1 → 2 → 3` entregan el 80 % del valor (aislamiento y despliegue seguro) con bajo riesgo. `4` es la corrección más importante de fondo (el límite por equipo hoy no existe). `5` y `6` según el entorno de despliegue elegido.
