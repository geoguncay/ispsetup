# 📡 ISP SETUP – Sistema de Gestión de Red ISP 

## 🚀 Inicio Rápido con Docker Compose

El proyecto incluye un entorno Docker optimizado que arranca todas las dependencias requeridas.

1. **Configurar el entorno:**
   Copia el archivo `.env.example` de la raíz a `.env` y define las variables de entorno principales (como las llaves de encriptación y base de datos):

   ```bash
   cp .env.example .env
   ```

2. **Levantar la infraestructura completa:**

   ```bash

   docker compose up --build
   ```

Este comando iniciará:

- **API Backend** en [http://localhost:8000](http://localhost:8000)
- **Frontend Web** en [http://localhost:5173](http://localhost:5173)
- **Adminer (Gestor DB)** en [http://localhost:8080](http://localhost:8080)
- **Redis y PostgreSQL** como bases de datos
- **Celery Worker & Beat** ejecutando tareas en segundo plano

En el primer arranque, abre el frontend y crea el administrador en `/setup`. Alternativa: define `ADMIN_SEED_EMAIL` y `ADMIN_SEED_PASSWORD` en `.env`.

---

## 💻 Desarrollo Local (Sin Docker)

Si prefieres ejecutar el código directamente en tu host local para un ciclo de desarrollo más ágil:

### Configuración del Backend

1. **Crear e iniciar el entorno virtual:**

   ```bash
   cd backend
   python3 -m venv .venv
   source .venv/bin/activate
   ```

2. **Instalar dependencias:**

   ```bash
   pip install -r requirements.txt
   ```

3. **Ejecutar el servidor Uvicorn en desarrollo:**

   ```bash
   uvicorn app.main:lifespan_app --reload --port 8000
   ```

   _(Nota: Asegúrate de tener instancias de PostgreSQL y Redis corriendo localmente y configuradas en el archivo `.env` del backend)._

### Configuración del Frontend

1. **Navegar e instalar paquetes de Node:**

   ```bash
   cd frontend
   npm install
   ```

2. **Ejecutar en modo dev:**

   ```bash
   npm run dev
   ```

---

## 🧪 Pruebas Unitarias y de Integración

El backend cuenta con una completa suite de pruebas unitarias que validan la autenticación, flujos de sesión, endpoints de configuración e integración con ZeroTier (utilizando mocks de su API).

Para correr las pruebas localmente usando una base de datos en memoria SQLite y mockeando Redis:

1. Instala las dependencias de testing:

   ```bash
   cd backend
   pip install -r requirements-test.txt
   ```

2. Corre la suite de pruebas mediante Pytest:

   ```bash
   DATABASE_URL="sqlite:///:memory:" REDIS_URL="redis://localhost:6379/0" SECRET_KEY="testkey123456789testkey123456789xx" FERNET_KEY="wlphuDlhKvtsvUg8lnnjWzNKJSP1dDzCZuYMFdhLcJg=" ENVIRONMENT=development python3 -m pytest tests/
   ```

---

## 🌐 Acceso remoto vía ZeroTier

La plataforma completa (API, frontend, Adminer) puede quedar accesible desde cualquier lugar sin exponer puertos a Internet, uniendo el servidor a una red [ZeroTier](https://www.zerotier.com/) privada.

### Administración de nodos desde la app (Routers y otros equipos)

En **Ajustes → Integraciones → ZeroTier** puedes:

1. Crear una red en [my.zerotier.com](https://my.zerotier.com) y generar un API Token de ZeroTier Central.
2. Pegar el **Network ID** y el **API Token** en la app (se cifran con la misma clave `FERNET_KEY` que las contraseñas de los routers).
3. Ver el estado de la red y **autorizar/revocar** los nodos que se unan (Routers, laptops de técnicos, el propio servidor, etc.) sin salir del panel.
4. Al agregar o editar un Router, vincularlo a un nodo ZeroTier autorizado autocompleta su IP con la dirección asignada por ZeroTier.

### Acceso remoto al servidor completo (opcional)

Para que el propio servidor (no solo los routers) sea alcanzable desde cualquier lugar:

```bash
# Solo en hosts Linux — network_mode: host no se comporta igual en
# Docker Desktop para Mac/Windows.
docker compose --profile zerotier up -d zerotier
docker compose exec zerotier zerotier-cli join <NETWORK_ID>
```

Luego autoriza el nuevo nodo desde **Ajustes → Integraciones → ZeroTier** en la app (aparecerá como pendiente). Como el contenedor usa `network_mode: host`, cualquier puerto que Docker ya publica (`5173`, `8000`, etc.) queda accesible también desde la IP ZeroTier del servidor, sin tocar el resto del stack.

---

## 🛠️ Stack Tecnológico

El proyecto está estructurado como un monorepo para facilitar la gestión conjunta de todos los servicios.

### Backend (API & Workers)

- **Lenguaje:** Python 3.12+
- **Framework:** FastAPI (REST + WebSockets)
- **Base de Datos:** PostgreSQL 16 (con particionado mensual para muestras de tráfico)
- **Caché y Mensajería:** Redis 7 (broker de Celery y almacén de sesiones activas)
- **Tareas Asíncronas:** Celery & Celery Beat (health check periódico, recolección de tráfico, suspensiones automáticas)
- **Conectividad Routers:** `librouteros` (Pool de conexiones persistentes con reconexión automática)
- **ORM & Migraciones:** SQLAlchemy 2.0+ con migraciones Alembic (se aplican solas al arrancar la API)
- **Seguridad:** Cifrado Fernet para credenciales de routers y hashes de contraseñas de usuarios con bcrypt directo.

### Frontend (Panel Administrativo Web)

- **Framework:** React 18+ (Vite 5+ & TypeScript 5+)
- **Estilos:** Tailwind CSS 3.4+ & Componentes interactivos de **shadcn/ui**
- **Manejo de Estado:** Zustand (estado global) & TanStack Query v5 (caché e interactividad con el servidor)
- **Gráficos:** Recharts (tráfico en tiempo real y consumo de datos)
- **Mapas:** Leaflet + markercluster (clientes, routers, APs y enlaces PtP/PtMP en radio y fibra)
- **Formularios:** React Hook Form + validaciones estructuradas con Zod

---

## 📁 Estructura del Proyecto

```text
ispsetup/
├── backend/                  # Código fuente del backend (FastAPI)
│   ├── app/
│   │   ├── api/              # Routers FastAPI por módulo (auth, routers_api, load_balancers_api, clients,
│   │   │                     #   reports_api, map_topology_api, dashboard_api, zerotier_api...)
│   │   ├── models/           # Modelos de base de datos SQLAlchemy (user, router, system_settings...)
│   │   ├── schemas/          # Esquemas de validación Pydantic (user, router, zerotier...)
│   │   ├── services/         # Lógica de negocio (Routers, SRI, zerotier, etc.)
│   │   │   └── zerotier/     # Cliente de API de ZeroTier Central
│   │   ├── core/             # Configuración del sistema, auth, base de datos y seguridad
│   │   └── workers/          # Tareas asíncronas de Celery
│   ├── tests/                # Pruebas unitarias e integración (Pytest, incluye test_zerotier.py)
│   ├── alembic/              # Migraciones de base de datos (Alembic)
│   ├── migrations/           # Scripts SQL históricos
│   └── requirements.txt      # Dependencias del backend
├── frontend/                 # Panel web de administración (React)
│   ├── src/
│   │   ├── components/       # Componentes visuales comunes (AppLayout, RouterFormDialog...)
│   │   ├── pages/            # Vistas por módulo (dashboard/, reports/, maps/, settings/, Router, Clients...)
│   │   ├── stores/           # Almacenes de estado global (Zustand)
│   │   └── services/         # Clientes de consumo de API (incluye zerotier.ts)
├── architecture/             # Recursos visuales y diagramas SVG
├── nginx/                    # Archivos de configuración para proxy inverso
└── docker-compose.yml        # Orquestación de infraestructura en desarrollo (con soporte para --profile zerotier)
```

---

## 🩺 Solución de problemas

### La API no arranca y el login no responde

Síntoma: `docker compose ps` muestra `api` como *Up* pero `GET /api/health` no responde, y los logs
terminan en `ISP SETUP iniciando…` sin `Application startup complete`. Suele ser un bloqueo en la
base de datos durante las migraciones del arranque. Para comprobarlo:

```bash
docker exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "select pid, state, wait_event_type, pg_blocking_pids(pid) as bloqueado_por, left(query,80) from pg_stat_activity where datname = current_database();"
```

Si hay sesiones con `wait_event_type = Lock` y una `ALTER TABLE …` en el centro, el arranque quedó
esperando a otra sesión. Desde 2026-10-10 `run_migrations` corre en `AUTOCOMMIT` para evitar que las
migraciones retengan bloqueos entre sentencias; si aun así ocurre, termina la sesión huérfana con
`select pg_terminate_backend(<pid>);` y reinicia `api`.

---
