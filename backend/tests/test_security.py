import json
from datetime import UTC, datetime, timedelta
from io import BytesIO
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from app import security


def signed_token(private_key, **overrides):
    now = datetime.now(UTC)
    claims = {
        "sub": "user-subject-123",
        "username": "alex@example.test",
        "iss": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool",
        "client_id": "reportdesk-client",
        "token_use": "access",
        "iat": now,
        "exp": now + timedelta(minutes=5),
        "cognito:groups": ["Analysts"],
        **overrides,
    }
    return jwt.encode(claims, private_key, algorithm="RS256", headers={"kid": "test-key"})


@pytest.fixture()
def cognito_verifier(monkeypatch):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(
        security,
        "settings",
        SimpleNamespace(
            auth_mode="cognito",
            app_env="test",
            cognito_issuer="https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool",
            cognito_client_id="reportdesk-client",
        ),
    )
    monkeypatch.setattr(
        security,
        "_jwks_client",
        lambda: SimpleNamespace(
            get_signing_key_from_jwt=lambda _token: SimpleNamespace(key=private_key.public_key()),
        ),
    )
    return private_key


def credentials(token: str) -> HTTPAuthorizationCredentials:
    return HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)


def test_cognito_access_token_signature_and_analyst_group(cognito_verifier):
    principal = security.get_current_principal(credentials(signed_token(cognito_verifier)))
    assert principal.sub == "user-subject-123"
    assert principal.username == "alex@example.test"
    assert principal.role == "analyst"


@pytest.mark.parametrize(
    "claims",
    [
        {"token_use": "id"},
        {"client_id": "different-client"},
        {"iss": "https://wrong-issuer.example.test"},
        {"exp": datetime.now(UTC) - timedelta(minutes=1)},
    ],
)
def test_rejects_wrong_cognito_token_claims(cognito_verifier, claims):
    token = signed_token(cognito_verifier, **claims)
    with pytest.raises(HTTPException) as exc:
        security.get_current_principal(credentials(token))
    assert exc.value.status_code == 401


def test_employee_group_does_not_receive_analyst_access(cognito_verifier):
    token = signed_token(cognito_verifier, **{"cognito:groups": ["Employees"]})
    principal = security.get_current_principal(credentials(token))
    assert principal.role == "employee"
    with pytest.raises(HTTPException) as exc:
        security.require_analyst(principal)
    assert exc.value.status_code == 403


@pytest.fixture()
def supabase_verifier(monkeypatch):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(
        security,
        "settings",
        SimpleNamespace(
            auth_mode="supabase",
            supabase_url="https://reportdesk-demo.supabase.co",
            supabase_anon_key="public-test-key",
        ),
    )
    monkeypatch.setattr(
        security,
        "_supabase_jwks_client",
        lambda: SimpleNamespace(
            get_signing_key_from_jwt=lambda _token: SimpleNamespace(key=private_key.public_key()),
        ),
    )
    return private_key


def supabase_token(private_key, **overrides):
    now = datetime.now(UTC)
    claims = {
        "sub": "supabase-user-123",
        "email": "alex@example.test",
        "iss": "https://reportdesk-demo.supabase.co/auth/v1",
        "aud": "authenticated",
        "iat": now,
        "exp": now + timedelta(minutes=5),
        "app_metadata": {},
        **overrides,
    }
    return jwt.encode(claims, private_key, algorithm="RS256", headers={"kid": "supabase-test-key"})


def test_supabase_managed_app_metadata_grants_analyst(supabase_verifier):
    token = supabase_token(supabase_verifier, app_metadata={"role": "analyst"})
    principal = security.get_current_principal(credentials(token))
    assert principal.sub == "supabase-user-123"
    assert principal.username == "alex@example.test"
    assert principal.role == "analyst"


def test_supabase_user_metadata_cannot_grant_analyst_role(supabase_verifier):
    token = supabase_token(supabase_verifier, user_metadata={"role": "analyst"})
    principal = security.get_current_principal(credentials(token))
    assert principal.role == "employee"
    with pytest.raises(HTTPException) as exc:
        security.require_analyst(principal)
    assert exc.value.status_code == 403


def test_supabase_rejects_wrong_audience(supabase_verifier):
    token = supabase_token(supabase_verifier, aud="anon")
    with pytest.raises(HTTPException) as exc:
        security.get_current_principal(credentials(token))
    assert exc.value.status_code == 401


def test_supabase_legacy_symmetric_token_is_verified_by_auth_server(supabase_verifier, monkeypatch):
    token = jwt.encode(
        {"sub": "supabase-user-123", "aud": "authenticated", "exp": datetime.now(UTC) + timedelta(minutes=5)},
        "demo-signing-key-that-is-more-than-thirty-two-bytes",
        algorithm="HS256",
    )
    monkeypatch.setattr(
        security,
        "urlopen",
        lambda _request, timeout: BytesIO(
            json.dumps(
                {
                    "id": "supabase-user-123",
                    "email": "alex@example.test",
                    "app_metadata": {"role": "analyst"},
                }
            ).encode()
        ),
    )
    principal = security.get_current_principal(credentials(token))
    assert principal.role == "analyst"
