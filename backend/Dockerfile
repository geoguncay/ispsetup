# ─────────────────────────────────────────────────────────────
# Stage base: dependencias Python
# ─────────────────────────────────────────────────────────────
FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    curl ca-certificates gnupg \
    && rm -rf /var/lib/apt/lists/*

# pg_dump del mismo mayor que el servidor (postgres:16): un cliente más viejo se niega a
# volcar un servidor más nuevo. Lo usa el worker para los respaldos (app/services/backup.py).
RUN install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && . /etc/os-release \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ─────────────────────────────────────────────────────────────
# Stage development: hot-reload con uvicorn
# ─────────────────────────────────────────────────────────────
FROM base AS development

COPY . .

EXPOSE 8000

# El rol se elige con `command: python -m app.run <rol>` (o APP_ROLE).
ENV APP_ROLE=api
CMD ["python", "-m", "app.run"]

# ─────────────────────────────────────────────────────────────
# Stage production: gunicorn
# ─────────────────────────────────────────────────────────────
FROM base AS production

RUN pip install gunicorn==22.*

# Sin privilegios de root. Los directorios con estado se crean aquí para que los volúmenes
# con nombre hereden el dueño correcto la primera vez que se montan.
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app \
    && mkdir -p /app/celerybeat /app/static/uploads /backups

COPY --chown=app:app . .
RUN chown -R app:app /app/celerybeat /app/static /backups

USER app

EXPOSE 8000

# Mismo punto de entrada que desarrollo; con ENVIRONMENT=production el rol api usa gunicorn
# (WEB_CONCURRENCY workers). Otros roles: `python -m app.run worker|beat|collector|migrate`.
ENV APP_ROLE=api
CMD ["python", "-m", "app.run"]
