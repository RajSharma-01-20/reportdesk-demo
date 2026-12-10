from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from .config import settings

bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class Principal:
    sub: str
    username: str
    role: str
    groups: tuple[str, ...] = ()


@lru_cache(maxsize=1)
def _jwks_client() -> PyJWKClient:
    return PyJWKClient(
        settings.cognito_issuer + "/.well-known/jwks.json",
        cache_keys=True,
        cache_jwk_set=True,
        timeout=5,
    )


@lru_cache(maxsize=1)
def _supabase_jwks_client() -> PyJWKClient:
    return PyJWKClient(
        settings.supabase_url + "/auth/v1/.well-known/jwks.json",
        cache_keys=True,
        cache_jwk_set=True,
        timeout=5,
    )


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail="Sign in is required. Your session may have expired.",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _supabase_user(token: str) -> dict:
    """Ask Supabase Auth to validate projects still using a symmetric JWT key."""
    request = Request(
        settings.supabase_url + "/auth/v1/user",
        headers={"apikey": settings.supabase_anon_key, "Authorization": "Bearer " + token},
    )
    try:
        with urlopen(request, timeout=5) as response:
            payload = json.load(response)
    except HTTPError as exc:
        if exc.code in {400, 401, 403}:
            raise _unauthorized() from exc
        raise HTTPException(status_code=503, detail="Identity provider could not be reached.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise HTTPException(status_code=503, detail="Identity provider could not be reached.") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("id"), str):
        raise _unauthorized()
    return payload


def get_current_principal(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> Principal:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized()
    token = credentials.credentials

    if settings.auth_mode == "local":
        if settings.app_env == "production":
            raise HTTPException(
                status_code=503,
                detail="Local authentication is disabled in production.",
            )
        if token == "local-analyst":
            return Principal("local-demo-analyst", "Demo analyst", "analyst", ("Analysts",))
        if token == "local-employee":
            return Principal("local-demo-employee", "Demo employee", "employee", ("Employees",))
        if token == "local-employee-2":
            return Principal("local-demo-employee-2", "Other employee", "employee", ("Employees",))
        raise _unauthorized()

    if settings.auth_mode == "supabase":
        if not settings.supabase_url:
            raise HTTPException(status_code=503, detail="Identity provider is not configured.")
        try:
            token_header = jwt.get_unverified_header(token)
            if token_header.get("alg") in {"HS256", "HS384", "HS512"}:
                # Symmetric signing keys cannot be verified from a public JWKS. Delegate
                # verification to Supabase Auth instead of keeping its JWT secret here.
                claims = _supabase_user(token)
            else:
                try:
                    key = _supabase_jwks_client().get_signing_key_from_jwt(token).key
                except jwt.PyJWKClientError:
                    claims = _supabase_user(token)
                else:
                    claims = jwt.decode(
                        token,
                        key,
                        algorithms=["ES256", "RS256"],
                        issuer=settings.supabase_url + "/auth/v1",
                        audience="authenticated",
                        options={"require": ["exp", "iat", "sub", "iss", "aud"]},
                        leeway=30,
                    )
        except HTTPException:
            raise
        except jwt.PyJWTError as exc:
            raise _unauthorized() from exc
        except Exception as exc:
            raise HTTPException(status_code=503, detail="Identity provider could not be reached.") from exc

        subject = claims.get("sub", claims.get("id"))
        if not isinstance(subject, str) or not subject:
            raise _unauthorized()
        app_metadata = claims.get("app_metadata")
        metadata_role = app_metadata.get("role") if isinstance(app_metadata, dict) else None
        role = "analyst" if metadata_role == "analyst" else "employee"
        email = claims.get("email")
        username = email if isinstance(email, str) and email else subject
        return Principal(
            subject, username[:120], role, ("Analysts",) if role == "analyst" else ("Employees",)
        )

    if not settings.cognito_issuer or not settings.cognito_client_id:
        raise HTTPException(status_code=503, detail="Identity provider is not configured.")
    try:
        key = _jwks_client().get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            key,
            algorithms=["RS256"],
            issuer=settings.cognito_issuer,
            options={
                "verify_aud": False,
                "require": ["exp", "iat", "sub", "iss", "token_use", "client_id"],
            },
            leeway=30,
        )
    except jwt.PyJWTError as exc:
        raise _unauthorized() from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Identity provider could not be reached.") from exc

    if claims.get("token_use") != "access" or claims.get("client_id") != settings.cognito_client_id:
        raise _unauthorized()
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject:
        raise _unauthorized()
    raw_groups = claims.get("cognito:groups", [])
    groups = (
        tuple(value for value in raw_groups if isinstance(value, str)) if isinstance(raw_groups, list) else ()
    )
    role = "analyst" if {"Analysts", "Admins"}.intersection(groups) else "employee"
    username = claims.get("username")
    if not isinstance(username, str) or not username:
        username = subject
    return Principal(subject, username[:120], role, groups)


def require_analyst(principal: Principal = Depends(get_current_principal)) -> Principal:
    if principal.role != "analyst":
        raise HTTPException(status_code=403, detail="Analyst access is required.")
    return principal
