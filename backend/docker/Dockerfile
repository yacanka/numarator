# docker/Dockerfile.backend
FROM python:3.11-slim-bullseye

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Install system deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Install Python deps
COPY requirements/ ./requirements/
RUN pip install --upgrade pip && pip install -r requirements/production.txt

# Only application sources belong in the image; credentials and data are runtime inputs.
COPY manage.py ./manage.py
COPY config/ ./config/
COPY apps/ ./apps/

# Create dirs
RUN mkdir -p /app/logs /app/staticfiles /app/media /app/private_documents

# Create non-root user
RUN adduser --disabled-password --gecos '' appuser && \
    chown -R appuser:appuser /app
USER appuser

EXPOSE 8000
