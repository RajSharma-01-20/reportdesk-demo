FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd --system --gid 10001 reportdesk \
    && useradd --system --uid 10001 --gid reportdesk --home-dir /app reportdesk
COPY --chown=reportdesk:reportdesk app ./app
COPY --chown=reportdesk:reportdesk migrations ./migrations
COPY --chown=reportdesk:reportdesk alembic.ini ./alembic.ini
COPY --chown=reportdesk:reportdesk samples ./samples
RUN mkdir -p /app/data && chown reportdesk:reportdesk /app/data

EXPOSE 8000
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health/live', timeout=2)" || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
