# Reglas de código limpio

Reglas para mantener el código del proyecto manejable.

## 1. Tamaño de archivos

- **Umbral de alerta: 400 líneas** por archivo `.ts`/`.tsx` (propuesta; los refactors lo usaron como criterio). Un archivo por encima de 400 se divide antes de añadirle código nuevo.
- `frontend/src/types/api.generated.ts` está excluido: es generado.
- Al dividir, se conserva el comportamiento. Ningún refactor cambia UI, lógica ni SQL.

### Cómo dividir (patrón usado en los commits)

- **Secciones de JSX:** cada bloque visual pasa a un componente `<Nombre>Section` con una `interface NombreProps` explícita. El cuerpo JSX se mueve tal cual; el padre pasa los mismos identificadores como props.
- **El padre conserva el estado y los handlers.** La lógica pura (cálculos, transformaciones, simulaciones) va a un `.ts` sin React, como `clients/form/simulation.ts`.
- **Tipos y modelos** van a `*Types.ts` o `*Model.ts` (`reports/reportTypes.ts`, `services/plans/planModel.ts`).
- **Funciones `async`** deben exportarse explícitamente; una exportación que falte rompe el build y el tsc.
- **Re-exportaciones:** si un archivo grande se usa en muchos sitios, se convierte en barrel con exportaciones nombradas (`reports/shared.tsx`). No usar `export *`.
- **Carpetas por dominio:** `sections/`, `form/`, `rfDock/`, `workspace/`, en lugar de sufijos sueltos.
- **No eliminar props "sin uso" a ciegas:** antes de quitarlas, verificar que no las usa el JSX movido.

## 2. Componentes compartidos (kit de UI)

- Los diálogos y paneles usan `components/ui/Overlay`, `Modal` y `FormField`. No se escriben overlays a mano.
- Un patrón repetido en 3 o más sitios se extrae a `components/ui/` o a un módulo compartido de dominio (`components/maps/`, `lib/capacity.ts`). No se copia.
- Los módulos compartidos de dominio no importan de páginas: la dependencia va de páginas hacia componentes y libs.

## 3. Tipado

- **No usar `any`.** Usar tipos reales o `unknown` con un guardia.
- Los tipos de la API salen de `api.generated.ts` y se usan por el alias de `types/api.ts`. **No editar `api.generated.ts` a mano.** Para regenerarlo, ver `CLAUDE.md`.
- Los errores de la API se tratan con `apiError.ts`; los campos de formulario, con `formFields.ts`.
- Si cambian los schemas del backend, se regenera el tipo antes de tocar el frontend.

## 4. Hooks y estado

- **Ajuste de estado derivado del render:** usar `useDepsChanged` (`lib/useDepsChanged.ts`), no `setState` dentro de `useEffect`.
- Los efectos de mutación se separan del estado de la UI (patrón de ajustes de suspensión y métodos de pago).
- `exhaustive-deps` y `purity`: corregir solo cuando el cambio sea seguro. `Date.now()` en render no se toca sin revisar el efecto.

## 5. Backend

- Un módulo grande se divide en **paquete por dominio** (`app/api/clients/`, `services/reports/`) con las mismas rutas o funciones.
- Las re-exportaciones de modelos se declaran en `__all__`.
- `raise` dentro de `except` encadena la excepción (`raise ... from err`, regla B904).
- **No cambiar filtros de SQLAlchemy** (`== True`, `== None`) sin revisar el SQL que generan. Por eso `E712`/`E711` se conservan a propósito.
- Las migraciones SQL se mueven a `schema_patches.py` tal cual, con los valores verificados.

## 6. Lint y verificación

Antes de cerrar cualquier cambio:

```bash
cd frontend && npx tsc -b && npm run build && npm run lint
cd backend && ruff check app tests && python -m pytest -q
```

- **Línea base** (`CLAUDE.md`): el lint del frontend no debe subir por encima de ~104 avisos. El backend conserva los 55 avisos de `ruff`.
- Un refactor no añade avisos nuevos. Si un archivo movido tenía avisos antes, pueden quedarse, pero no se suman.
- Pruebas que fallan en `HEAD`: `test_alerts::test_rules_crud_events_ack_and_summary` y `test_role_smoke::test_beat_schedule_only_references_registered_tasks`. No se atribuyen al cambio actual.
- Los refactors se verifican comparando el código movido contra el original (líneas idénticas, salvo imports y renombres intencionados) o con un harness de salida igual, como se hizo con el KML.

## 7. Qué es un refactor (y qué no)

- **Refactor:** mover código, dividir archivos, extraer componentes o funciones, tipar, quitar código muerto. El comportamiento y la UI quedan iguales.
- **No es refactor:** cambiar texto visible, validaciones, filtros, SQL o flujos. Eso va en un commit aparte, con su propia descripción.
- Un commit de refactor no mezcla divisiones con correcciones de bugs.

## 8. Commits

- Mensaje en español.
- Cuerpo con lista de archivos o módulos afectados y el resultado de la verificación.
- No commitear `.env`, credenciales ni `.claude/settings.local.json`.

## 9. Nombres y comentarios

- Nombres y comentarios de dominio en español, como el código existente.
- Evitar nombres ambiguos (`x`, `tmp`, `data2`). En backend se corrigieron así `SelectionTooLarge` → `SelectionTooLargeError` y variables de una letra.
- Código muerto y `eslint-disable` sin uso se eliminan (en el lint hay directivas sin efecto que conviene quitar).

## 10. Cuándo dividir sin pedirlo

Antes de añadir una función nueva a un archivo de más de 400 líneas, dividir el archivo primero, en un commit propio, y después añadir la función. Así el cambio funcional queda separado del refactor y se revisa mejor.
