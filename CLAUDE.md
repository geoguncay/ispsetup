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

## Estado conocido

- `ruff check app tests` reporta 55 avisos: 25 son `E712`/`E711` en filtros SQL de SQLAlchemy (`== True`, `== None`), que se conservan a propósito porque cambiarlos altera el SQL; los otros 30 están en `tests/` (`E702`, `E741`, `N806`, `F841`, `B905`).
- `npm run lint` reporta ~194 errores pendientes (principalmente `no-explicit-any` y reglas de hooks de React).
- Pruebas que fallan en `HEAD` antes de estos cambios:
  - `tests/test_alerts.py::test_rules_crud_events_ack_and_summary`
  - `tests/test_role_smoke.py::test_beat_schedule_only_references_registered_tasks`
