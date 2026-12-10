from pathlib import Path

from app.email_parser import parse_email

SAMPLE = Path(__file__).resolve().parents[1] / "samples" / "demo-payroll.eml"


def test_extracts_headers_links_and_review_findings():
    parsed = parse_email(SAMPLE.read_bytes())

    assert parsed["subject"] == "Confirm your payroll profile"
    assert parsed["from_address"] == "payroll@payroll-workspace.example"
    assert parsed["reply_to"] == "payroll-help@fastmail.example"
    assert parsed["links"][0]["host"] == "payroll-update.example"
    assert {finding["code"] for finding in parsed["findings"]} == {
        "reply_to_domain_mismatch",
        "return_path_domain_mismatch",
        "spf_softfail",
        "dmarc_fail",
    }


def test_html_body_is_returned_as_plain_text_and_links_are_only_extracted():
    raw = b"""From: sender@example.test
Subject: HTML sample
Content-Type: text/html; charset=utf-8

<html><body><h1>Hello</h1><script>doNotShow()</script><a href="https://links.example/path">Review</a></body></html>
"""
    parsed = parse_email(raw)

    assert "Hello" in parsed["body_text"]
    assert "doNotShow" not in parsed["body_text"]
    assert parsed["links"][0]["host"] == "links.example"


def test_attachment_content_is_not_extracted_or_executed():
    raw = b"""From: sender@example.test
Subject: Attachment sample
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="x"

--x
Content-Type: text/plain

Please review the attached file.
--x
Content-Type: application/octet-stream; name="sample.bin"
Content-Disposition: attachment; filename="sample.bin"
Content-Transfer-Encoding: base64

YWJj
--x--
"""
    parsed = parse_email(raw)

    assert parsed["attachments"] == [
        {
            "filename": "sample.bin",
            "content_type": "application/octet-stream",
            "size_bytes": 3,
        }
    ]
    assert "abc" not in parsed["body_text"]


def test_rejects_content_without_email_headers():
    try:
        parse_email(b"just some text")
    except ValueError as exc:
        assert "headers" in str(exc)
    else:
        raise AssertionError("Unstructured content should be rejected.")


def test_rejects_files_over_five_megabytes():
    try:
        parse_email(b"From: sender@example.test\n\n" + b"x" * (5 * 1024 * 1024))
    except ValueError as exc:
        assert "5 MB" in str(exc)
    else:
        raise AssertionError("Oversize email should be rejected.")
