FROM node:22-alpine AS frontend-build
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd --system --gid 10001 reportdesk \
    && useradd --system --uid 10001 --gid reportdesk --home-dir /app reportdesk
COPY --chown=reportdesk:reportdesk backend/app ./app
COPY --chown=reportdesk:reportdesk backend/migrations ./migrations
COPY --chown=reportdesk:reportdesk backend/alembic.ini ./alembic.ini
COPY --chown=reportdesk:reportdesk backend/samples ./samples
COPY --from=frontend-build --chown=reportdesk:reportdesk /frontend/dist ./static
RUN mkdir -p /app/data && chown reportdesk:reportdesk /app/data
USER 10001:10001
EXPOSE 8000
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
