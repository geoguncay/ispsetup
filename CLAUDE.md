# CLAUDE.md

Guía para trabajar en este repositorio (backend FastAPI + frontend React/Vite).

## Comandos

Backend (desde `backend/`):

```bash
ruff check app tests       # lint (config en backend/ruff.toml)
python -m pytest -q        # pruebas; conftest.py usa SQLite en memoria
```

Frontend (desde `frontend/`):

```bash
npm run build              # tsc -b && vite build (typecheck + build)
npm run lint               # eslint
```

## Convenciones

- Nombres y comentarios de dominio en español, como el código existente.
- No cambies comportamiento en refactors: cada cambio debe dejar las pruebas en verde.
- No cambies filtros de SQLAlchemy (`== True`, `== None`) sin revisar el SQL que generan.
- Evita `any` en TypeScript; usa tipos reales o `unknown`.
- Reglas de código limpio (umbral de 400 líneas, cómo dividir archivos, kit de UI, hooks, verificación, commits): ver `docs/REGLAS_CODIGO_LIMPIO.md`.

## Estado conocido

- `ruff check app tests` reporta 55 avisos: 25 son `E712`/`E711` en filtros SQL de SQLAlchemy (`== True`, `== None`), que se conservan a propósito porque cambiarlos altera el SQL; los otros 30 están en `tests/` (`E702`, `E741`, `N806`, `F841`, `B905`).
- `npm run lint` reporta ~108 problemas pendientes: 65 `no-explicit-any`, 21 `only-export-components`, 9 `incompatible-library` (react-hook-form, no corregible en el código de la app), 6 `purity` (`Date.now()` en render) y 2 `exhaustive-deps`. Los avisos `set-state-in-effect` ya están resueltos con `useDepsChanged` (`src/lib/useDepsChanged.ts`).
- Pruebas que fallan en `HEAD` antes de estos cambios:
  - `tests/test_alerts.py::test_rules_crud_events_ack_and_summary`
  - `tests/test_role_smoke.py::test_beat_schedule_only_references_registered_tasks`

## Tipos del backend en el frontend

`frontend/src/types/api.generated.ts` se genera desde el OpenAPI del backend. Regenéralo cuando cambien los schemas:

```bash
cd backend
SECRET_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
FERNET_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ADMIN_SEED_PASSWORD=x \
DATABASE_URL=sqlite:// REDIS_URL=redis://localhost:6379/0 \
python -c "import json; from app.main import app; print(json.dumps(app.openapi()))" > /tmp/openapi.json
cd ../frontend
npx --yes openapi-typescript@7.13.0 /tmp/openapi.json -o src/types/api.generated.ts
```

No edites ese archivo a mano. Los alias para usarlos están en `src/types/api.ts`.
