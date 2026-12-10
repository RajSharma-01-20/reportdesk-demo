from __future__ import annotations

from functools import lru_cache

from .config import settings


@lru_cache(maxsize=1)
def _s3_client():
    import boto3

    return boto3.client("s3")


def save_original(report_id: str, raw_email: bytes) -> str:
    if settings.email_storage == "database":
        return ""
    if not settings.upload_bucket:
        raise RuntimeError("S3 email storage is selected but UPLOAD_BUCKET is not set.")
    key = "reports/" + report_id + ".eml"
    request = {
        "Bucket": settings.upload_bucket,
        "Key": key,
        "Body": raw_email,
        "ContentType": "message/rfc822",
        "ServerSideEncryption": "aws:kms",
        "Metadata": {"report-id": report_id},
    }
    if settings.s3_kms_key_arn:
        request["SSEKMSKeyId"] = settings.s3_kms_key_arn
    _s3_client().put_object(**request)
    return key


def read_original(key: str) -> bytes:
    if not key or not settings.upload_bucket:
        raise FileNotFoundError("Original email is not available.")
    response = _s3_client().get_object(Bucket=settings.upload_bucket, Key=key)
    body = response["Body"]
    try:
        return body.read()
    finally:
        body.close()


def delete_original(key: str) -> None:
    if key and settings.upload_bucket:
        _s3_client().delete_object(Bucket=settings.upload_bucket, Key=key)
