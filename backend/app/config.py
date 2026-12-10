from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote_plus

DEFAULT_DATA_DIR = Path(__file__).resolve().parents[1] / "data"
DEFAULT_DATA_DIR.mkdir(parents=True, exist_ok=True)
DEFAULT_CORS_ORIGINS = (
    ""
    if os.getenv("APP_ENV", "development").strip().lower() == "production"
    else "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080"
)


def _flag(name: str, default: str = "false") -> bool:
    return os.getenv(name, default).strip().lower() in {"1", "true", "yes", "on"}


def _database_url() -> str:
    configured = os.getenv("DATABASE_URL", "").strip()
    if configured:
        if configured.startswith("postgresql://"):
            return configured.replace("postgresql://", "postgresql+psycopg://", 1)
        return configured
    host = os.getenv("DB_HOST", "").strip()
    if host:
        user = quote_plus(os.getenv("DB_USER", "reportdesk"))
        password = quote_plus(os.getenv("DB_PASSWORD", ""))
        name = quote_plus(os.getenv("DB_NAME", "reportdesk"))
        sslmode = "?sslmode=require" if os.getenv("APP_ENV", "development").lower() == "production" else ""
        return f"postgresql+psycopg://{user}:{password}@{host}:5432/{name}{sslmode}"
    return f"sqlite:///{DEFAULT_DATA_DIR / 'reportdesk.sqlite3'}"


@dataclass(frozen=True)
class Settings:
    app_env: str = os.getenv("APP_ENV", "development").strip().lower()
    auth_mode: str = os.getenv("AUTH_MODE", "local").strip().lower()
    database_url: str = _database_url()
    demo_seed: bool = _flag("DEMO_SEED", "true")
    email_storage: str = os.getenv("EMAIL_STORAGE", "database").strip().lower()
    upload_bucket: str = os.getenv("UPLOAD_BUCKET", "").strip()
    s3_kms_key_arn: str = os.getenv("S3_KMS_KEY_ARN", "").strip()
    retention_days: int = int(os.getenv("RETENTION_DAYS", "90"))
    cognito_issuer: str = os.getenv("COGNITO_ISSUER", "").rstrip("/")
    cognito_client_id: str = os.getenv("COGNITO_CLIENT_ID", "").strip()
    cognito_domain: str = os.getenv("COGNITO_DOMAIN", "").rstrip("/")
    supabase_url: str = os.getenv("SUPABASE_URL", "").rstrip("/")
    supabase_anon_key: str = os.getenv("SUPABASE_ANON_KEY", "").strip()
    public_base_url: str = os.getenv(
        "PUBLIC_BASE_URL", os.getenv("RENDER_EXTERNAL_URL", "http://localhost:8080")
    ).rstrip("/")
    serve_frontend: bool = _flag("SERVE_FRONTEND", "false")
    cors_origins: tuple[str, ...] = tuple(
        origin.strip()
        for origin in os.getenv(
            "CORS_ORIGINS",
            DEFAULT_CORS_ORIGINS,
        ).split(",")
        if origin.strip()
    )


settings = Settings()

if settings.app_env not in {"development", "test", "production"}:
    raise RuntimeError("APP_ENV must be development, test, or production.")
if settings.auth_mode not in {"local", "cognito", "supabase"}:
    raise RuntimeError("AUTH_MODE must be local, cognito, or supabase.")
if settings.email_storage not in {"database", "s3"}:
    raise RuntimeError("EMAIL_STORAGE must be database or s3.")
if not 7 <= settings.retention_days <= 365:
    raise RuntimeError("RETENTION_DAYS must be between 7 and 365.")
if settings.app_env == "production":
    if settings.auth_mode == "cognito":
        if settings.email_storage != "s3" or not settings.upload_bucket:
            raise RuntimeError("Cognito production requires private S3 email storage.")
        if not settings.cognito_issuer or not settings.cognito_client_id or not settings.cognito_domain:
            raise RuntimeError("Cognito production requires its issuer, app client ID, and hosted UI domain.")
    elif settings.auth_mode == "supabase":
        if not settings.supabase_url or not settings.supabase_anon_key:
            raise RuntimeError("Supabase production requires SUPABASE_URL and SUPABASE_ANON_KEY.")
        if settings.email_storage != "database":
            raise RuntimeError(
                "Supabase demo hosting stores original emails in the managed PostgreSQL database."
            )
        if (
            not settings.database_url.startswith("postgresql")
            or "sslmode=require" not in settings.database_url
        ):
            raise RuntimeError("Supabase production requires a PostgreSQL DATABASE_URL with sslmode=require.")
    else:
        raise RuntimeError("Production requires Cognito or Supabase authentication.")
    if not settings.public_base_url.startswith("https://"):
        raise RuntimeError("Production requires an HTTPS PUBLIC_BASE_URL.")
    if settings.demo_seed:
        raise RuntimeError("DEMO_SEED must be false in production.")
    if settings.database_url.startswith("sqlite"):
        raise RuntimeError("Production requires PostgreSQL, not SQLite.")
