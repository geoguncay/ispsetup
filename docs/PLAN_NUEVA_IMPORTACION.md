# Plan: Gestión masiva de clientes (importar, exportar, migrar y cambiar de plan)

Este plan reemplaza al de «nueva importación». Las Fases 1–3 ya están hechas en la rama `feat/importacion-clientes`. Los nuevos requerimientos se organizan en las Fases 4–8.

## 1. Requerimientos

1. El botón **Importar** de la página de Clientes pasa a llamarse **Gestión masiva** y abre un modal que concentra todas las acciones masivas.
2. **Importación rápida:** el asistente actual de 3 pasos, con las columnas básicas.
3. **Importación completa (avanzada):** para archivos que salieron de la **exportación** de este mismo sistema. Restaura y actualiza todos los datos, no solo los de contacto.
4. **Exportación de clientes** a Excel o CSV, con filtros y dos niveles de detalle (básica y completa).
5. **Cambio de plan masivo.**
6. **Migración de clientes de un router a otro.**
7. **Nombres y apellidos:** cada palabra empieza con mayúscula y el resto va en minúscula. Esto aplica a todas las importaciones. Hoy se guardan tal como vienen en el archivo.

## 2. Ya hecho (Fases 1–3)

- Asistente de 3 pasos (Subir, Revisar, Resultado), con validación automática, corrección en línea y descarga de filas con error.
- Lectura de `.csv` (comillas, `;`, BOM, Latin-1) y `.xlsx` (`POST /clients/import/parse`).
- Commit tolerante por fila: una fila mala ya no rechaza el lote.
- Importación como trabajo de Celery con barra de progreso (`ClientImportJob`, `POST /clients/import/jobs`, `GET /clients/import/jobs/{id}`). Las contraseñas PPPoE se borran del trabajo al terminar.
- Servicio compartido `services/client_import.py`.
- Si la cédula ya existe: omitir o actualizar datos de contacto (`on_duplicate`).
- Crear planes al vuelo y mapeos guardados en el navegador.
- Teléfono opcional y plantilla sin la columna MAC.

## 3. Nombre y entrada

**Botón: «Gestión masiva»**, con el mismo lugar y estilo que hoy. Alternativas: «Herramientas de datos» o «Importar y exportar». Se recomienda «Gestión masiva» porque cubre también migrar y cambiar de plan, que no son importar ni exportar.

**Pantalla inicial del modal:** cinco tarjetas con título y una línea de explicación. Al elegir una, el modal muestra su asistente y un enlace «Volver» a las tarjetas.

| Tarjeta | Para qué sirve |
|---|---|
| Importación rápida | Cargar clientes nuevos desde un Excel o CSV sencillo |
| Importación completa | Cargar o actualizar todos los datos desde un archivo exportado |
| Exportar clientes | Descargar clientes con filtros, en Excel o CSV |
| Cambiar de plan | Mover un grupo de clientes a otro plan |
| Migrar de router | Pasar clientes de un router a otro |

## 4. Normalización de nombres (Fase 4)

**Regla:** se aplica a `apellidos` y `nombres`.
- Se recortan los espacios y se colapsan los repetidos.
- Todo va en minúscula y luego cada palabra empieza con mayúscula, respetando tildes y la ñ.
- Se capitaliza también después de guion y de apóstrofe: `maría-josé` pasa a `María-José` y `d'angelo` pasa a `D'Angelo`.
- Según lo pedido, **todas** las palabras empiezan con mayúscula, incluidas las partículas: `De La Cruz`, `Del Pozo`.

**Dónde se aplica:**
1. **Backend (autoridad):** una función única `normalize_person_name()` en `app/core/validators.py`, usada por `validate`, por el servicio `import_clients` y por la importación completa. Así, cualquier cliente que llegue por la API de importación queda normalizado, sin depender de lo que haga el navegador.
2. **Frontend:** se muestra el valor normalizado en la tabla de revisión, para que el usuario vea el resultado antes de importar.
3. **Actualización de existentes:** también normaliza los nombres que se escriben sobre un cliente existente.

**Fuera de alcance:** el alta manual de un cliente y la edición individual. Queda como decisión (sección 9).

**Pruebas:** casos con mayúsculas, minúsculas, espacios dobles, guiones, apóstrofes, tildes y ñ.

## 5. Exportación (Fase 5)

**Endpoint:** `GET /clients/export?format=xlsx|csv&detail=basic|full&router_id=&plan_id=&status=&q=`. Los filtros son los mismos de la lista de clientes. También permite exportar solo los clientes seleccionados en la lista.

**Columnas básicas:** apellidos, nombres, cédula, teléfono, dirección, email, estado, router, plan, tipo, ip, mac, usuario_ppp, medio.

**Columnas completas (agrega):** id, latitud, longitud, inicio_facturacion, dia_inicio_periodo, tipo de facturación, fecha de creación. Los encabezados coinciden con los alias del importador, para que **exportar y volver a importar funcione sin mapear nada**. Router y plan van por nombre.

**Contraseñas PPPoE:**
- No se exportan por defecto.
- Solo un administrador puede marcar «Incluir contraseñas PPPoE». Se muestra una advertencia de que el archivo es sensible.
- El evento queda en auditoría con el número de clientes y si se incluyeron contraseñas.

**Implementación:**
- Excel con `openpyxl`, ya dependencia.
- Hasta cierto número de filas se genera en la misma petición; por encima, como trabajo en segundo plano que luego se descarga.
- Cédulas y teléfonos se escriben como texto, para no perder el cero inicial.
- Nuevo evento de auditoría `EXPORT_CLIENTS`.

## 6. Importación completa (Fase 6)

**Entrada:** un archivo de la exportación completa, ya sea tal cual o editado por el usuario.

**Coincidencia:** por `id` si viene en el archivo y, si no, por cédula.

**Qué hace por fila:**
- Si el cliente no existe, lo crea con todos sus datos.
- Si existe, calcula las diferencias campo por campo y las aplica según lo que el usuario autorice.

**Campos que puede actualizar** (más que el modo «Actualizar existentes» actual): datos de contacto, estado activo o inactivo, medio, coordenadas, datos de facturación, plan, router, IP y credenciales PPPoE.
- **Plan:** usa la misma lógica del cambio de plan (sección 7).
- **Router, IP y PPPoE:** reutiliza la lógica de migración (sección 8). La parte de `update_client` que sincroniza con MikroTik se extrae a un servicio.

**Vista previa de cambios (lo que la distingue de la rápida):** una tabla «Antes → Después» por fila con solo los campos que cambian. El usuario elige qué grupos de cambios aplicar mediante casillas:
- Contacto
- Plan
- Router y red
- Facturación
- Estado

Las filas sin cambios se cuentan aparte y se omiten.

**Seguridad:**
- No toca a ningún cliente que no venga en el archivo.
- Nunca borra clientes.
- Los cambios de router y de plan piden confirmación explícita con el número de clientes afectados.

## 7. Cambio de plan masivo (Fase 7)

**Selección de clientes** (componente compartido con la migración, sección 8):
- Por filtros: router, plan actual, estado y búsqueda.
- Por archivo: una lista de cédulas.
- Por marcado manual en una tabla.

**Destino:**
- **Un plan para todos:** el plan nuevo para toda la selección.
- **Mapa plan → plan:** una tabla con los planes actuales presentes en la selección, cada uno con su plan nuevo.
- **Por archivo:** columnas `cedula, plan`.

**Cuándo se aplica**, igual que el cambio individual hoy:
- **Ahora:** `apply_plan_change`, con sincronización en MikroTik y factura de ajuste por prorrateo cuando corresponda.
- **En el próximo ciclo:** deja `pending_plan_id`, y la facturación mensual lo aplica al iniciar el período.

**Vista previa:**
- Clientes por plan.
- Cuántas facturas de ajuste se generarían y por qué monto total.
- Clientes omitidos: ya tienen ese plan, no tienen IP o PPPoE, o están suspendidos.

**Ejecución:** trabajo en segundo plano con progreso. Si la sincronización con MikroTik falla para un cliente, ese cliente **no cambia** (así se comporta `apply_plan_change`) y aparece en «fallidos», con botón «Reintentar solo los fallidos».

## 8. Migración de router (Fase 8)

**Selección:** igual que en la sección 7, más «todos los clientes del router origen». Se elige el **router destino**.

**Cómo se trata la red del cliente:**
- **IP estática:**
  - «Mantener la misma IP», por defecto. Útil cuando el destino atiende la misma red.
  - «Asignar IP nueva», desde una columna `ip_nueva` en un archivo o desde un rango del destino.
- **PPPoE:** se crea el perfil del plan en el destino si falta, se crea el secreto con el mismo usuario y se conserva la contraseña.
- **Cola y address-list:** se crean en el destino con el plan vigente.

**Orden de operaciones por cliente** (para no dejar a nadie sin servicio):
1. Crear en el destino.
2. Actualizar `router_id` y la IP en la base, y confirmar.
3. Quitar del origen.

Si el paso 3 falla, el cliente queda migrado y la baja en el origen va a la cola de sincronización (`router_sync_queue`) con operaciones nuevas `remove_*`. Si falla el paso 1, el cliente no cambia.

**Vista previa (simulación) con conflictos:**
- IP ya usada en el destino.
- Usuario PPPoE repetido en el destino.
- Destino inactivo o sin conexión.
- Plan sin perfil de velocidad.

El usuario puede excluir clientes conflictivos o corregirlos con IP nueva.

**Reversión:** el resultado guarda por cliente el origen y el destino. El botón «Revertir esta migración» crea el trabajo inverso solo para los clientes migrados con éxito.

**Auditoría:** un evento por trabajo, más el detalle por cliente.

## 9. Arquitectura compartida

| Pieza | Qué es |
|---|---|
| Trabajo genérico | `ClientImportJob` pasa a un trabajo de operaciones masivas con `kind` (`import_quick`, `import_full`, `change_plan`, `migrate_router`, `export`) y `params` (JSON). La migración Alembic es nueva (`0008`), para no depender de si la `0007` ya se aplicó en algún entorno. |
| Servicios | Un módulo por operación en `app/services/bulk/` (importación rápida y completa, cambio de plan, migración, exportación). Los trabajos de Celery solo los invocan. |
| Selector de clientes | Un componente y un endpoint (`POST /clients/bulk/preview`) que resuelven filtros, archivo de cédulas o marcado manual y devuelven conteos y conflictos. |
| Modal | `BulkManagementDialog` con la pantalla de tarjetas y un asistente por acción, que reusa los pasos «subir», «revisar», «ejecutar con progreso» y «resultado». El `ClientImportDialog` actual pasa a ser el asistente de importación rápida. |
| Seguimiento | Los trabajos en curso y los recientes se listan en el modal («Actividad»). Se puede cerrar el modal y volver a ver el resultado por `job_id`. Esto resuelve el límite actual de que no se puede cerrar mientras importa. |
| Permisos | Admin y técnico para importar, exportar sin contraseñas y cambiar de plan. **Solo administrador** para migrar de router y para exportar contraseñas PPPoE. A confirmar. |
| Auditoría | Un evento por operación: `IMPORT_CLIENT_FILE` (existente), `EXPORT_CLIENTS`, `BULK_CHANGE_PLAN` y `BULK_MIGRATE_ROUTER`. |

## 10. Fases

**Estado de la Fase 7:** hecha. `POST /clients/bulk/plan-change/preview`, `POST /clients/bulk/plan-change/jobs` y `POST /clients/bulk/plan-change/jobs/{id}/retry`; el avance se consulta con `GET /clients/import/jobs/{id}` (mismo trabajo genérico, `kind="change_plan"`). La lógica de asignar plan se extrajo a `services/plan_assignment.py` y la usan tanto `POST /clients/{id}/assign-plan` como el trabajo masivo, así que el prorrateo y la sincronización con MikroTik son los mismos. Selección por filtros o por archivo (cédula + nombre del plan); destino: un plan para todos, plan por plan, o el del archivo; momento: ahora o próximo período. La vista previa y el trabajo comparten `build_plan_changes`. Reglas: se omiten los que ya tienen el plan destino, los suspendidos o inactivos en el cambio inmediato (re-sincronizar su IP podría reactivarlos), y los sin plan en el cambio al próximo período. Máximo 5000 clientes por operación. Un cliente que falla conserva su plan y se puede reintentar. Se audita un evento `BULK_CHANGE_PLAN` por trabajo.

**Estado de la Fase 5:** hecha. `GET /clients/export` (filtros de la lista: router, plan, estado y tipo; `format=xlsx|csv`; `detail=basic|full`) y `GET /clients/export/count`. La lista y la exportación comparten `apply_client_filters` (`services/client_export.py`). Los encabezados coinciden con los alias del importador. Las contraseñas PPPoE solo salen con `include_passwords=true`, solo para administradores, y la exportación se audita (`EXPORT_CLIENTS`). Diferencias respecto al diseño: la exportación es síncrona con un tope de 20 000 clientes (413 si se supera, con mensaje para aplicar filtros), no hay trabajo en segundo plano, y no se exportan clientes marcados a mano. En CSV se neutralizan las fórmulas (`=`, `@`, `+`/`-` no numéricos); en Excel todo va como texto, así se conservan los ceros iniciales.

**Estado de la Fase 4:** hecha. `normalize_person_name()` en `app/core/validators.py` se aplica en `validate` y en `import_clients` (que cubre el commit síncrono, el trabajo en segundo plano y «actualizar existentes»), y el frontend muestra el resultado en la revisión. El botón ahora es **Gestión masiva** (`BulkManagementDialog`), con las 5 tarjetas (solo «Importación rápida» activa) y la actividad reciente. El trabajo tiene `kind` y `params` (migración `0008`) y hay `GET /clients/import/jobs`. Se puede cerrar el asistente mientras importa y seguir el avance en «Actividad». La normalización no se aplica al alta ni a la edición manual de un cliente (decisión abierta 3).

| Fase | Contenido | Depende de |
|---|---|---|
| 4 (hecha) | Normalización de nombres en backend y frontend. Botón «Gestión masiva» y modal con las tarjetas (la rápida funcional; las demás «Próximamente»). Trabajo genérico con `kind` y vista de actividad. | Fases 1–3 |
| 5 (hecha) | Exportación básica y completa, en Excel y CSV, con filtros, auditoría y contraseñas opcionales para administradores. | 4 |
| 6 | Importación completa, con vista previa «Antes → Después» y actualización de plan, router y red. | 5 (formato) y 7–8 (lógica) |
| 7 (hecha) | Cambio de plan masivo. | 4 |
| 8 | Migración de router, con simulación, cola de bajas y reversión. | 4 |

El orden recomendado es 4, 5, 7, 8 y 6. La importación completa va al final porque reutiliza la lógica de plan y de router, y consume el formato de la exportación.

## 11. Decisiones abiertas

1. **Nombre del botón:** ¿«Gestión masiva» o prefieres otro?
2. **Partículas en los nombres:** la regla pedida pone todo en mayúscula inicial (`De La Cruz`). ¿Es lo deseado, o `de la Cruz`?
3. **Alta y edición manual:** ¿la normalización de nombres también debe aplicarse al crear o editar un cliente a mano?
4. **Permisos:** ¿migrar de router y exportar contraseñas solo para administradores?
5. **Contraseñas PPPoE en la exportación:** ¿se permiten con advertencia, o nunca?
6. **Cambio de plan:** ¿«ahora» y «próximo ciclo» como opciones, o solo una de las dos?
7. **Migración y la misma IP:** ¿se mantiene la IP por defecto, o siempre se asigna una nueva?

**Estado de la Fase 8:** hecha (solo administradores). `POST /clients/bulk/router-migration/preview`, `/jobs`, `/jobs/{id}/retry` y `/jobs/{id}/revert`; trabajo genérico `kind="migrate_router"`. Selección por filtros (plan, estado, tipo, búsqueda) del router origen; IP: mantener la misma o IP nueva desde archivo (cédula + ip), sin asignación por rango. La simulación detecta conflictos (sin IP, IP inválida o ya usada en el destino/repetida, sin secret PPPoE, usuario ya existente en el destino, sin plan activo) y esos clientes no se tocan. Orden de ejecución: revalidar → crear en el destino → mover en la base → quitar del origen; si quitar del origen falla, se encola en `router_sync_queue` y se cuenta como «bajas pendientes». No se limpia configuración parcial en el destino si falla la creación (el mensaje lo advierte). Los inactivos se mueven sin activarlos. La reversión es un trabajo inverso sobre los migrados. Máximo 5000 clientes. Auditoría `BULK_MIGRATE_ROUTER`.

**Estado de la Fase 6:** hecha (solo administradores). `POST /clients/bulk/full-import/preview` y `/jobs` (trabajo `kind="import_full"`, seguimiento con `GET /clients/import/jobs/{id}`). El servidor reconoce los encabezados de la exportación completa (y alias comunes); coincide por `id` y, si no, por cédula; celda vacía = sin cambio; nunca borra. Grupos que el usuario autoriza con casillas: clientes nuevos, contacto, facturación, plan (`assign_plan`, ahora o próximo período) y router/red (reutiliza `build_migration`/`execute_migration`, con IP del archivo). Vista «Antes → Después» por cliente; filas con error y sin cambios se cuentan aparte. **No se aplica** (se informa aparte): cambio de estado (usar Suspender/Reactivar), cambio de IP o de usuario PPPoE dentro del mismo router. Cada cliente es independiente; reimportar el mismo archivo es idempotente. Los datos y contraseñas del trabajo se vacían al terminar. Auditoría `IMPORT_FULL_CLIENTS`. Máximo 5000 filas.
