# Plan: nueva importación de clientes (simple para el usuario)

## Problemas de hoy (qué se sintió difícil)

| Problema | Efecto en el usuario |
|---|---|
| 5 pasos con dos fases extra (resumen y mapeo de planes) | Se pierde y no sabe cuánto falta |
| Hay que elegir modo (static/pppoe/mixto) y router antes de ver el archivo | Decide sin saber qué contiene el archivo |
| Solo CSV con coma | Los Excel y los CSV de Excel en español (`;`) fallaban o se leían mal |
| Los errores aparecen fila por fila en pantalla | Tiene que corregir en Excel y volver a subir sin saber cuáles quedaron |
| El commit es una sola petición de hasta 180 s | Si se corta, no sabe qué se importó |
| Los duplicados se omiten sin opción | No puede actualizar clientes existentes |

## Ya corregido en esta rama

- El parser CSV soporta comillas, saltos de línea dentro de campos, BOM y delimitador `,` `;` o tabulador.
- Se pueden mapear `medio`, `inicio_facturacion` y `dia_inicio_periodo`. Antes se leían, pero nunca llegaban.
- `tipo` y `medio` se normalizan (`" STATIC "`, `Fibra`, `estático`…). En modo mixto, si falta `tipo`, se infiere por `usuario_ppp`.
- El pre-mapeo de columnas usa alias, y cada columna se usa una sola vez.
- El plan es opcional en modo estático, para que se cree la cola de ancho de banda.
- `validate` ahora comprueba lo mismo que exige el esquema: dirección ≥ 5 caracteres, IP válida, MAC `XX:XX:XX:XX:XX:XX`, correo, día 1–31 y fecha ISO.
- `commit` ya no responde 422 para todo el lote cuando una fila es mala. Cada fila se valida por separado y la mala aparece en `failures`.
- Test nuevo: `backend/tests/test_client_import.py`.

## Diseño de la nueva experiencia (3 pasos)

### Paso 1 · Subir
- Arrastrar y soltar `.csv` o `.xlsx`. Al subir, se lee la primera hoja.
- Plantilla descargable única, con una columna `tipo` opcional. Desaparece la elección de modo.
- Se muestra una vista previa de las primeras 5 filas, para confirmar que el archivo se leyó bien.

### Paso 2 · Revisar (todo en una sola pantalla)
- **Router destino:** un selector, con un router por defecto. También puede venir de una columna `router`.
- **Columnas:** mapeo automático con alias. Solo se muestran las que no se pudieron resolver, en un bloque «Necesita tu ayuda». Las demás quedan colapsadas.
- **Planes:** los nombres que no coinciden salen en una lista con un selector, o con la opción «Crear plan nuevo».
- **Resultado en vivo:** un resumen con «120 listos · 8 duplicados · 5 con errores». Se revalida automáticamente al cambiar cualquier opción.
- **Filas con error:** corrección en línea, en la propia tabla (editar la celda y revalidar), sin volver a Excel.
- **Descarga:** «Descargar filas con error (CSV)», con una columna `motivo`, para corregir fuera y volver a subir.
- **Duplicados:** elegir entre «Omitir» (por defecto) y «Actualizar existentes» (teléfono, dirección, correo, plan).

### Paso 3 · Importar
- Botón «Importar N clientes». Se ejecuta como trabajo en segundo plano, con barra de progreso.
- Se puede cerrar la ventana. El avance sigue visible en la lista de clientes y llega una notificación al terminar.
- Resumen final: importados, fallidos (con descarga del CSV de errores) y pendientes de sincronizar con el router (con botón «Reintentar»).

## Cambios técnicos necesarios

1. **Backend: importación como job.** Un modelo `client_import_job` (estado, totales, errores por fila, usuario). Un worker Celery procesa por lotes de 25 y la sincronización con el router va aparte. Endpoints: `POST /clients/import/jobs`, `GET /clients/import/jobs/{id}`.
2. **Backend: modo upsert.** Un parámetro `on_duplicate = skip | update`, con la cédula como clave.
3. **Backend: un solo servicio.** Extraer `validate` y `commit` a `services/client_import.py`, para que compartan reglas y no se dupliquen en `api/clients.py`.
4. **Backend: Excel.** Leer `.xlsx` con `openpyxl`, que ya es dependencia. Mantener la lectura en el navegador solo para CSV.
5. **Frontend: un asistente de 3 pasos.** Dividir `ClientImportDialog.tsx` (~1000 líneas) en `UploadStep`, `ReviewStep` y `ResultStep`, con la lógica de parseo en `lib/csv.ts`, con tests.
6. **Frontend: mapeos guardados.** Recordar en `localStorage` el mapeo por conjunto de encabezados.
7. **Tests:** parser (comillas, `;`, BOM), validación de cada regla, commit parcial, upsert y job (progreso y reintento).

## Fases sugeridas

1. **Fase 1 (hecha):** asistente de 3 pasos (Subir, Revisar, Resultado), validación automática, corrección en línea, descarga de filas con error y soporte `.xlsx` (`POST /clients/import/parse`). Sin cambios de modelo.
2. **Fase 2 (hecha, salvo el reintento de sync desde el asistente):** importación como trabajo de Celery (`client_import_jobs`, `POST /clients/import/jobs`, `GET /clients/import/jobs/{id}`) con barra de progreso. El servicio compartido está en `services/client_import.py`. Las filas con contraseñas PPPoE se borran del trabajo al terminar. El asistente no se puede cerrar mientras importa: el seguimiento por `job_id` tras cerrar queda para después.
3. **Fase 3 (hecha):** «Si la cédula ya existe: omitir / actualizar datos de contacto» (`on_duplicate`; actualiza nombres, teléfono, dirección y correo, sin tocar plan, IP ni PPPoE), crear planes al vuelo desde el asistente (nombre, bajada, subida y precio; usa `POST /plans`) y mapeo de columnas, planes y router recordados en `localStorage` por conjunto de encabezados.

## Decisiones que necesito de ti

- ¿La opción «Actualizar existentes» es necesaria desde el inicio, o basta con «Omitir»?
- ¿Los archivos de los clientes vienen de Excel, de otro sistema (Mikrotik, billing) o de CSV propios?
- ¿Cuántos clientes suelen importarse por lote (decenas, cientos, miles)? Eso decide si la Fase 2 es urgente.
