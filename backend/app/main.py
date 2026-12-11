from __future__ import annotations

import asyncio
import logging
import re
import secrets
import time
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from urllib.parse import quote
from uuid import uuid4

from alembic import command
from alembic.config import Config
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select, text
from sqlalchemy.orm import Session, selectinload

from .config import settings
from .db import (
    Activity,
    CaseMessage,
    Note,
    Report,
    SessionLocal,
    get_db,
    utc_now,
)
from .email_parser import MAX_EMAIL_BYTES, parse_email
from .retention import purge_expired
from .schemas import CaseMessageCreate, NoteCreate, ReportUpdate
from .security import Principal, get_current_principal, require_analyst
from .storage import delete_original, read_original, save_original

logger = logging.getLogger("reportdesk.api")
ALLOWED_STATUSES = {"new", "in_review", "waiting", "resolved"}
ALLOWED_DISPOSITIONS = {"suspicious", "benign", "needs_context"}
ALLOWED_REPORTER_CONCERNS = {
    "unexpected_sender",
    "unusual_link",
    "password_or_mfa_request",
    "payment_request",
    "unexpected_attachment",
    "urgent_or_threatening_language",
    "something_else",
    "unsure",
}
ALLOWED_ACTIONS_TAKEN = {
    "nothing_yet",
    "clicked_link",
    "opened_attachment",
    "replied",
    "entered_credentials_or_mfa",
    "reported_elsewhere",
    "unsure",
}
SAMPLE_EMAIL = Path(__file__).resolve().parents[1] / "samples" / "demo-payroll.eml"


class UploadTooLarge(Exception):
    pass


class UploadLimitMiddleware:
    """Bound the complete multipart body, including chunked requests."""

    def __init__(self, app, limit: int):
        self.app = app
        self.limit = limit

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") != "POST" or scope.get("path") != "/api/reports":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        content_length = headers.get(b"content-length")
        max_request_bytes = self.limit + 128 * 1024
        if content_length:
            try:
                if int(content_length) > max_request_bytes:
                    await self._too_large(send)
                    return
            except ValueError:
                await send(
                    {
                        "type": "http.response.start",
                        "status": 400,
                        "headers": [(b"content-type", b"application/json")],
                    }
                )
                await send(
                    {
                        "type": "http.response.body",
                        "body": b'{"detail":"Invalid Content-Length header."}',
                    }
                )
                return
        size = 0

        async def limited_receive():
            nonlocal size
            message = await receive()
            if message.get("type") == "http.request":
                size += len(message.get("body", b""))
                if size > max_request_bytes:
                    raise UploadTooLarge
            return message

        try:
            await self.app(scope, limited_receive, send)
        except UploadTooLarge:
            await self._too_large(send)

    async def _too_large(self, send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"cache-control", b"no-store"),
                    (b"x-content-type-options", b"nosniff"),
                ],
            }
        )
        await send(
            {
                "type": "http.response.body",
                "body": b'{"detail":"Email files must be 5 MB or smaller."}',
            }
        )


def _created_at(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _message_view(message: CaseMessage) -> dict:
    return {
        "id": message.id,
        "created_at": _created_at(message.created_at),
        "author": message.author,
        "kind": message.kind,
        "body": message.body,
    }


def _summary(report: Report) -> dict:
    return {
        "id": report.id,
        "case_id": report.case_id,
        "created_at": _created_at(report.created_at),
        "updated_at": _created_at(report.updated_at),
        "reporter_name": report.reporter_name,
        "reason": report.reason,
        "concerns": report.concerns or [],
        "actions_taken": report.actions_taken or [],
        "filename": report.filename,
        "size_bytes": report.size_bytes,
        "subject": report.subject,
        "from_name": report.from_name,
        "from_address": report.from_address,
        "reply_to": report.reply_to,
        "return_path": report.return_path,
        "email_date": report.email_date,
        "authentication_results": report.authentication_results,
        "links": report.links or [],
        "attachments": report.attachments or [],
        "findings": report.findings or [],
        "status": report.status,
        "disposition": report.disposition,
        "assignee": report.assignee,
    }


def _detail(report: Report) -> dict:
    data = _summary(report)
    data.update(
        {
            "body_text": report.body_text,
            "notes": [
                {
                    "id": note.id,
                    "created_at": _created_at(note.created_at),
                    "author": note.author,
                    "body": note.body,
                    "visibility": note.visibility,
                }
                for note in report.notes
            ],
            "events": [
                {
                    "id": item.id,
                    "created_at": _created_at(item.created_at),
                    "actor": item.actor,
                    "action": item.action,
                }
                for item in report.events
            ],
            "messages": [_message_view(item) for item in report.messages],
        }
    )
    return data


def _employee_view(report: Report) -> dict:
    return {
        "case_id": report.case_id,
        "created_at": _created_at(report.created_at),
        "updated_at": _created_at(report.updated_at),
        "subject": report.subject,
        "from_address": report.from_address,
        "status": report.status,
        "disposition": report.disposition,
        "messages": [_message_view(item) for item in report.messages],
    }


def _report_query(case_id: str):
    return (
        select(Report)
        .where(Report.case_id == case_id)
        .options(
            selectinload(Report.notes),
            selectinload(Report.events),
            selectinload(Report.messages),
        )
    )


def _find_report(db: Session, case_id: str) -> Report:
    report = db.scalar(_report_query(case_id))
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found.")
    return report


def _find_owned_report(db: Session, case_id: str, principal: Principal) -> Report:
    report = _find_report(db, case_id)
    if report.reporter_sub != principal.sub:
        raise HTTPException(status_code=404, detail="Report not found.")
    return report


def _next_case_id(db: Session) -> str:
    for _ in range(10):
        value = "RD-" + secrets.token_hex(6).upper()
        if db.scalar(select(Report.id).where(Report.case_id == value)) is None:
            return value
    raise HTTPException(status_code=503, detail="Could not allocate a report number. Try again.")


def _record_event(db: Session, report: Report, actor: str, action: str) -> None:
    report.events.append(Activity(actor=actor[:120], action=action[:255]))
    report.updated_at = utc_now()


def _create_report(
    db: Session,
    raw_email: bytes,
    filename: str,
    reason: str,
    concerns: list[str],
    actions_taken: list[str],
    principal: Principal,
) -> Report:
    try:
        parsed = parse_email(raw_email)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    report_id = str(uuid4())
    case_id = _next_case_id(db)
    object_key = save_original(report_id, raw_email)
    report = Report(
        id=report_id,
        case_id=case_id,
        reporter_sub=principal.sub,
        reporter_name=principal.username[:120] or "Employee",
        reporter_email=None,
        reason=reason[:2000],
        concerns=concerns,
        actions_taken=actions_taken,
        filename=filename.replace("\\", "/").rsplit("/", 1)[-1][:255],
        size_bytes=len(raw_email),
        raw_email=raw_email if settings.email_storage == "database" else None,
        raw_email_key=object_key or None,
        status="new",
        **parsed,
    )
    try:
        db.add(report)
        db.flush()
        _record_event(db, report, principal.username, "Submitted email report")
        db.commit()
        db.refresh(report)
    except Exception:
        db.rollback()
        if object_key:
            try:
                delete_original(object_key)
            except Exception:
                logger.exception("Could not remove an unreferenced uploaded email object")
        raise
    return report


def _seed_demo_report() -> None:
    if not settings.demo_seed or not SAMPLE_EMAIL.exists():
        return
    with SessionLocal() as db:
        if db.scalar(select(Report.id).limit(1)) is not None:
            return
        analyst = Principal("local-demo-analyst", "Security analyst", "analyst", ("Analysts",))
        report = _create_report(
            db,
            SAMPLE_EMAIL.read_bytes(),
            SAMPLE_EMAIL.name,
            "The message asks me to confirm payroll details through a link.",
            ["payment_request", "unusual_link"],
            ["nothing_yet"],
            Principal("local-demo-employee", "Mei Tanaka", "employee", ("Employees",)),
        )
        report.assignee = "Security analyst"
        report.status = "new"
        db.add(
            Note(
                report_id=report.id,
                author=analyst.username,
                body="Synthetic demo case: review the recorded header results. No verdict has been assigned.",
                visibility="internal",
            )
        )
        db.commit()


def _migrate() -> None:
    backend_dir = Path(__file__).resolve().parents[1]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "migrations"))
    command.upgrade(config, "head")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _migrate()
    _seed_demo_report()
    retention_task = asyncio.create_task(_demo_retention_loop()) if settings.auth_mode == "supabase" else None
    logger.info("ReportDesk API started with environment=%s", settings.app_env)
    try:
        yield
    finally:
        if retention_task is not None:
            retention_task.cancel()
            with suppress(asyncio.CancelledError):
                await retention_task


async def _demo_retention_loop() -> None:
    while True:
        try:
            with SessionLocal() as db:
                removed = purge_expired(db)
            if removed:
                logger.info("Demo retention removed %s expired reports", removed)
        except Exception:
            logger.exception("Demo retention pass failed")
        await asyncio.sleep(24 * 60 * 60)


app = FastAPI(
    title="ReportDesk API",
    description="Evidence extraction and human analyst review for employee-reported email.",
    version="2.0.0",
    lifespan=lifespan,
    docs_url=None if settings.app_env == "production" else "/docs",
    redoc_url=None if settings.app_env == "production" else "/redoc",
)

if settings.cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )
app.add_middleware(UploadLimitMiddleware, limit=MAX_EMAIL_BYTES)


@app.middleware("http")
async def request_security_and_logging(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "")
    if not re.fullmatch(r"[A-Za-z0-9-]{1,80}", request_id):
        request_id = str(uuid4())
    request.state.request_id = request_id
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Unhandled API error request_id=%s path=%s", request_id, request.url.path)
        raise
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Cache-Control"] = "no-store"
    duration_ms = round((time.perf_counter() - started) * 1000, 2)
    logger.info(
        "request_id=%s method=%s path=%s status=%s duration_ms=%s",
        request_id,
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response


@app.get("/api/auth/config")
def auth_config() -> dict:
    if settings.auth_mode == "local":
        return {"mode": "local"}
    if settings.auth_mode == "supabase":
        return {
            "mode": "supabase",
            "url": settings.supabase_url,
            "anon_key": settings.supabase_anon_key,
        }
    return {
        "mode": "cognito",
        "client_id": settings.cognito_client_id,
        "domain": settings.cognito_domain,
        "issuer": settings.cognito_issuer,
        "callback_url": settings.public_base_url + "/auth/callback",
        "logout_url": settings.public_base_url + "/",
    }


@app.get("/api/health/live")
@app.get("/api/health")
def health_live() -> dict:
    return {"status": "ok"}


@app.get("/api/health/ready")
def health_ready(db: Session = Depends(get_db)) -> dict:
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Database is unavailable.") from exc
    return {"status": "ready"}


@app.get("/api/me")
def current_user(principal: Principal = Depends(get_current_principal)) -> dict:
    return {
        "sub": principal.sub,
        "username": principal.username,
        "role": principal.role,
    }


@app.get("/api/my/reports")
def list_my_reports(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> dict:
    stmt = (
        select(Report)
        .where(Report.reporter_sub == principal.sub)
        .order_by(Report.created_at.desc())
        .limit(100)
    )
    reports = db.scalars(stmt).all()
    return {
        "items": [_employee_view(report) for report in reports],
        "total": len(reports),
    }


@app.get("/api/my/reports/{case_id}")
def get_my_report(
    case_id: str,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_owned_report(db, case_id, principal)
    return _employee_view(report)


@app.post("/api/my/reports/{case_id}/messages", status_code=201)
def add_employee_message(
    case_id: str,
    message_data: CaseMessageCreate,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_owned_report(db, case_id, principal)
    body = message_data.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="Write a reply before sending it.")
    if report.status != "waiting" or not report.messages or report.messages[-1].kind != "context_request":
        raise HTTPException(
            status_code=409,
            detail="There is no unanswered request for more information.",
        )
    report.messages.append(
        CaseMessage(
            actor_sub=principal.sub,
            author=principal.username[:120],
            kind="employee_reply",
            body=body,
        )
    )
    report.status = "in_review"
    report.disposition = None
    _record_event(db, report, principal.username, "Employee provided requested context")
    db.commit()
    return _employee_view(_find_report(db, case_id))


@app.post("/api/reports", status_code=201)
async def submit_report(
    file: Annotated[UploadFile, File()],
    reason: Annotated[str, Form()] = "",
    concerns: Annotated[list[str] | None, Form()] = None,
    actions_taken: Annotated[list[str] | None, Form()] = None,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> dict:
    if not file.filename or not file.filename.lower().endswith(".eml"):
        raise HTTPException(status_code=415, detail="Upload an email saved as a .eml file.")
    content = await file.read(MAX_EMAIL_BYTES + 1)
    await file.close()
    if len(content) > MAX_EMAIL_BYTES:
        raise HTTPException(status_code=413, detail="Email files must be 5 MB or smaller.")
    concerns = concerns or []
    actions_taken = actions_taken or []
    if (
        len(reason) > 2000
        or len(concerns) > len(ALLOWED_REPORTER_CONCERNS)
        or len(actions_taken) > len(ALLOWED_ACTIONS_TAKEN)
    ):
        raise HTTPException(status_code=422, detail="A report field exceeds its maximum length.")
    normalized_concerns = list(dict.fromkeys(value.strip() for value in concerns))
    normalized_actions = list(dict.fromkeys(value.strip() for value in actions_taken))
    if any(value not in ALLOWED_REPORTER_CONCERNS for value in normalized_concerns):
        raise HTTPException(status_code=422, detail="Choose valid concern options.")
    if "unsure" in normalized_concerns and len(normalized_concerns) > 1:
        raise HTTPException(status_code=422, detail="Choose either a concern or unsure.")
    if any(value not in ALLOWED_ACTIONS_TAKEN for value in normalized_actions):
        raise HTTPException(status_code=422, detail="Choose valid action options.")
    if ({"nothing_yet", "unsure"} & set(normalized_actions)) and len(normalized_actions) > 1:
        raise HTTPException(status_code=422, detail="Nothing yet and unsure must be selected on their own.")
    report = _create_report(
        db,
        content,
        file.filename,
        reason.strip(),
        normalized_concerns,
        normalized_actions,
        principal,
    )
    return _summary(report)


@app.get("/api/reports/{case_id}/status")
def report_status(
    case_id: str,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_report(db, case_id)
    if principal.role != "analyst" and report.reporter_sub != principal.sub:
        raise HTTPException(status_code=404, detail="Report not found.")
    return {
        "case_id": report.case_id,
        "status": report.status,
        "disposition": report.disposition,
        "updated_at": _created_at(report.updated_at),
    }


@app.get("/api/reports")
def list_reports(
    status: str | None = None,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> dict:
    if status and status not in ALLOWED_STATUSES:
        raise HTTPException(status_code=422, detail="Unknown report status.")
    stmt = select(Report).order_by(Report.created_at.desc()).limit(100)
    if status:
        stmt = stmt.where(Report.status == status)
    reports = db.scalars(stmt).all()
    return {"items": [_summary(report) for report in reports], "total": len(reports)}


@app.get("/api/reports/{case_id}")
def get_report(
    case_id: str,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> dict:
    return _detail(_find_report(db, case_id))


@app.get("/api/reports/{case_id}/original")
def get_original_email(
    case_id: str,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> Response:
    report = _find_report(db, case_id)
    try:
        content = (
            report.raw_email if report.raw_email is not None else read_original(report.raw_email_key or "")
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="The original email is no longer available.") from exc
    except Exception as exc:
        logger.exception("Original email read failed case_id=%s", report.case_id)
        raise HTTPException(status_code=503, detail="The original email could not be retrieved.") from exc
    filename = report.filename.replace("\r", "").replace("\n", "")
    return Response(
        content=content,
        media_type="message/rfc822",
        headers={
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename),
            "Cache-Control": "no-store",
        },
    )


@app.patch("/api/reports/{case_id}")
def update_report(
    case_id: str,
    update: ReportUpdate,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_report(db, case_id)
    changes = update.model_dump(exclude_unset=True)
    actions: list[str] = []
    for key, value in changes.items():
        if key == "status":
            if value not in ALLOWED_STATUSES:
                raise HTTPException(status_code=422, detail="Unknown report status.")
            if report.status != value:
                actions.append("Status changed to " + value.replace("_", " "))
        elif key == "disposition":
            if value is not None and value not in ALLOWED_DISPOSITIONS:
                raise HTTPException(status_code=422, detail="Unknown review outcome.")
            if report.disposition != value:
                label = value.replace("_", " ") if value else "cleared"
                actions.append("Assessment recorded: " + label)
        elif key == "assignee":
            value = " ".join((value or "").split())[:120]
            if report.assignee != value:
                actions.append("Assigned to " + (value or "unassigned"))
        setattr(report, key, value)
    for action in actions:
        _record_event(db, report, principal.username, action)
    db.commit()
    return _detail(_find_report(db, case_id))


@app.post("/api/reports/{case_id}/notes", status_code=201)
def add_note(
    case_id: str,
    note_data: NoteCreate,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_report(db, case_id)
    note_body = note_data.body.strip()
    if not note_body:
        raise HTTPException(status_code=422, detail="Write a note before saving.")
    note = Note(
        report_id=report.id,
        author=principal.username[:120],
        body=note_body,
        visibility="internal",
    )
    report.notes.append(note)
    _record_event(db, report, principal.username, "Added an internal note")
    db.commit()
    return _detail(_find_report(db, case_id))


@app.post("/api/reports/{case_id}/context-requests", status_code=201)
def request_context(
    case_id: str,
    message_data: CaseMessageCreate,
    principal: Principal = Depends(require_analyst),
    db: Session = Depends(get_db),
) -> dict:
    report = _find_report(db, case_id)
    body = message_data.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="Write a request before sending it.")
    report.messages.append(
        CaseMessage(
            actor_sub=principal.sub,
            author=principal.username[:120],
            kind="context_request",
            body=body,
        )
    )
    report.status = "waiting"
    report.disposition = "needs_context"
    _record_event(db, report, principal.username, "Requested more information from the reporter")
    db.commit()
    return _detail(_find_report(db, case_id))


if settings.serve_frontend:
    frontend_dir = Path("/app/static")
    if not (frontend_dir / "index.html").is_file():
        raise RuntimeError("SERVE_FRONTEND is enabled but the built frontend is missing.")
    app.mount("/assets", StaticFiles(directory=frontend_dir / "assets"), name="frontend-assets")

    @app.get("/", include_in_schema=False)
    def frontend_index() -> FileResponse:
        return FileResponse(frontend_dir / "index.html")

    @app.get("/{path:path}", include_in_schema=False)
    def frontend_routes(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found.")
        return FileResponse(frontend_dir / "index.html")
