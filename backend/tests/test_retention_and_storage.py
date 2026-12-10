from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

from app import storage
from app.db import Report, SessionLocal
from app.retention import purge_expired

EMPLOYEE = {"Authorization": "Bearer local-employee"}
SAMPLE = Path(__file__).resolve().parents[1] / "samples" / "demo-payroll.eml"


def test_retention_dry_run_and_cascade_delete(client):
    response = client.post(
        "/api/reports",
        headers=EMPLOYEE,
        files={"file": ("message.eml", SAMPLE.read_bytes(), "message/rfc822")},
    )
    assert response.status_code == 201
    report = response.json()
    case_id = report["case_id"]
    with SessionLocal() as db:
        row = db.query(Report).filter_by(case_id=case_id).one()
        row.created_at = datetime.now(UTC) - timedelta(days=91)
        db.commit()
        assert purge_expired(db, dry_run=True) == 1
        assert db.query(Report).filter_by(case_id=case_id).count() == 1
        assert purge_expired(db) == 1
        assert db.query(Report).filter_by(case_id=case_id).count() == 0


def test_s3_email_storage_uses_private_kms_encryption(monkeypatch):
    calls = []
    body = BytesIO(b"From: sender@example.test\n\nHello")
    fake_client = SimpleNamespace(
        put_object=lambda **kwargs: calls.append(("put", kwargs)),
        get_object=lambda **kwargs: {"Body": body},
        delete_object=lambda **kwargs: calls.append(("delete", kwargs)),
    )
    monkeypatch.setattr(
        storage,
        "settings",
        SimpleNamespace(
            email_storage="s3",
            upload_bucket="private-reportdesk",
            s3_kms_key_arn="arn:aws:kms:us-east-1:123456789012:key/test-key",
        ),
    )
    monkeypatch.setattr(storage, "_s3_client", lambda: fake_client)

    key = storage.save_original("report-1", b"From: sender@example.test\n\nHello")
    assert key == "reports/report-1.eml"
    put = calls[0][1]
    assert put["ServerSideEncryption"] == "aws:kms"
    assert put["SSEKMSKeyId"].endswith("test-key")
    assert put["Bucket"] == "private-reportdesk"
    assert storage.read_original(key) == b"From: sender@example.test\n\nHello"
    storage.delete_original(key)
    assert calls[-1][0] == "delete"
