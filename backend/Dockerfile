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

COPY . .

EXPOSE 8000

# Mismo punto de entrada que desarrollo; con ENVIRONMENT=production el rol api usa gunicorn
# (WEB_CONCURRENCY workers). Otros roles: `python -m app.run worker|beat|collector|migrate`.
ENV APP_ROLE=api
CMD ["python", "-m", "app.run"]
