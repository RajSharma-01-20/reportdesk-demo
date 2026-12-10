from pathlib import Path

from app.email_parser import MAX_EMAIL_BYTES

ANALYST = {"Authorization": "Bearer local-analyst"}
EMPLOYEE = {"Authorization": "Bearer local-employee"}
SAMPLE = Path(__file__).resolve().parents[1] / "samples" / "demo-payroll.eml"
OTHER_EMPLOYEE = {"Authorization": "Bearer local-employee-2"}


def submit(client, *, headers=EMPLOYEE, filename="message.eml", content=None):
    return client.post(
        "/api/reports",
        headers=headers,
        data={
            "reason": "The reply address looks unexpected.",
        },
        files={"file": (filename, content or SAMPLE.read_bytes(), "message/rfc822")},
    )


def test_authentication_and_role_boundaries(client):
    assert client.get("/api/reports").status_code == 401
    assert client.get("/api/reports", headers=EMPLOYEE).status_code == 403
    assert client.get("/api/my/reports", headers=ANALYST).status_code == 200
    assert client.get("/api/me", headers=EMPLOYEE).json()["role"] == "employee"
    assert client.get("/api/me", headers=ANALYST).json()["role"] == "analyst"
    assert client.get("/api/auth/config").json() == {"mode": "local"}


def test_employee_submission_is_private_and_analyst_can_review(client):
    response = submit(client)
    assert response.status_code == 201
    report = response.json()
    case_id = report["case_id"]
    assert len(case_id) == 15
    assert report["status"] == "new"
    assert report["reporter_name"] == "Demo employee"
    assert {finding["code"] for finding in report["findings"]} >= {
        "reply_to_domain_mismatch",
        "spf_softfail",
    }
    assert "raw_email" not in report
    assert "reporter_sub" not in report

    own = client.get("/api/my/reports", headers=EMPLOYEE).json()
    assert own["total"] == 1
    assert own["items"][0]["case_id"] == case_id
    assert "body_text" not in own["items"][0]

    assert client.get(f"/api/my/reports/{case_id}", headers=OTHER_EMPLOYEE).status_code == 404
    assert client.get(f"/api/reports/{case_id}", headers=EMPLOYEE).status_code == 403
    assert client.get(f"/api/reports/{case_id}/status", headers=OTHER_EMPLOYEE).status_code == 404
    assert client.get(f"/api/reports/{case_id}/status", headers=EMPLOYEE).json()["status"] == "new"

    detail = client.get(f"/api/reports/{case_id}", headers=ANALYST)
    assert detail.status_code == 200
    assert detail.json()["body_text"]
    assert detail.json()["notes"] == []
    assert client.get("/api/reports", headers=ANALYST).json()["total"] == 1


def test_reporter_attribution_cannot_be_spoofed_by_form_fields(client):
    response = client.post(
        "/api/reports",
        headers=EMPLOYEE,
        data={
            "reporter_name": "Chief Executive",
            "reporter_email": "ceo@example.test",
            "reason": "This identity should be ignored.",
        },
        files={"file": ("message.eml", SAMPLE.read_bytes(), "message/rfc822")},
    )
    assert response.status_code == 201
    assert response.json()["reporter_name"] == "Demo employee"


def test_analyst_review_notes_and_audit_events(client):
    report = submit(client).json()
    case_id = report["case_id"]
    update = client.patch(
        f"/api/reports/{case_id}",
        headers=ANALYST,
        json={
            "status": "resolved",
            "disposition": "suspicious",
            "assignee": "Analyst One",
        },
    )
    assert update.status_code == 200
    assert update.json()["status"] == "resolved"
    assert update.json()["disposition"] == "suspicious"
    assert any("Assessment recorded" in event["action"] for event in update.json()["events"])

    note = client.post(
        f"/api/reports/{case_id}/notes",
        headers=ANALYST,
        json={"body": "Reviewed the reported header values."},
    )
    assert note.status_code == 201
    assert note.json()["notes"][0]["author"] == "Demo analyst"
    assert (
        client.post(
            f"/api/reports/{case_id}/notes",
            headers=EMPLOYEE,
            json={"body": "Not allowed"},
        ).status_code
        == 403
    )
    assert (
        client.patch(f"/api/reports/{case_id}", headers=EMPLOYEE, json={"status": "resolved"}).status_code
        == 403
    )


def test_context_request_employee_reply_and_status_transition(client):
    case_id = submit(client).json()["case_id"]
    request = client.post(
        f"/api/reports/{case_id}/context-requests",
        headers=ANALYST,
        json={"body": "Can you confirm whether you expected a payroll update today?"},
    )
    assert request.status_code == 201
    assert request.json()["status"] == "waiting"
    assert request.json()["messages"][0]["kind"] == "context_request"

    employee_case = client.get(f"/api/my/reports/{case_id}", headers=EMPLOYEE)
    assert employee_case.status_code == 200
    assert "events" not in employee_case.json()
    assert "body_text" not in employee_case.json()
    assert client.get(f"/api/my/reports/{case_id}", headers=OTHER_EMPLOYEE).status_code == 404

    reply = client.post(
        f"/api/my/reports/{case_id}/messages",
        headers=EMPLOYEE,
        json={"body": "I was not expecting a payroll change."},
    )
    assert reply.status_code == 201
    assert reply.json()["status"] == "in_review"
    assert [message["kind"] for message in reply.json()["messages"]] == [
        "context_request",
        "employee_reply",
    ]
    assert (
        client.post(
            f"/api/my/reports/{case_id}/messages",
            headers=EMPLOYEE,
            json={"body": "A second unsolicited reply."},
        ).status_code
        == 409
    )

    analyst_case = client.get(f"/api/reports/{case_id}", headers=ANALYST).json()
    assert analyst_case["messages"][-1]["body"] == "I was not expecting a payroll change."
    assert any("requested context" in event["action"].lower() for event in analyst_case["events"])


def test_original_email_download_is_analyst_only(client):
    case_id = submit(client).json()["case_id"]
    forbidden = client.get(f"/api/reports/{case_id}/original", headers=EMPLOYEE)
    assert forbidden.status_code == 403
    downloaded = client.get(f"/api/reports/{case_id}/original", headers=ANALYST)
    assert downloaded.status_code == 200
    assert downloaded.content == SAMPLE.read_bytes()
    assert downloaded.headers["x-content-type-options"] == "nosniff"
    assert "attachment" in downloaded.headers["content-disposition"]


def test_upload_and_update_validation(client):
    assert submit(client, filename="message.txt").status_code == 415
    assert submit(client, content=b"just some text").status_code == 422
    assert submit(client, content=b"From: a@example.test\n\n" + b"x" * MAX_EMAIL_BYTES).status_code == 413

    case_id = submit(client).json()["case_id"]
    assert (
        client.patch(f"/api/reports/{case_id}", headers=ANALYST, json={"status": "malicious"}).status_code
        == 422
    )
    assert (
        client.patch(f"/api/reports/{case_id}", headers=ANALYST, json={"unexpected": "field"}).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/reports/{case_id}/context-requests",
            headers=ANALYST,
            json={"body": " "},
        ).status_code
        == 422
    )


def test_missing_report_and_health(client):
    assert client.get("/api/reports/RD-DOESNTEXIST", headers=ANALYST).status_code == 404
    assert client.get("/api/health/live").json() == {"status": "ok"}
    assert client.get("/api/health/ready").json() == {"status": "ready"}
