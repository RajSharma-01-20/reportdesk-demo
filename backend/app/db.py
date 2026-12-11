from __future__ import annotations

from collections.abc import Generator
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from sqlalchemy import (
    JSON,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    create_engine,
    event,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    mapped_column,
    relationship,
    sessionmaker,
)

from .config import settings

DATABASE_URL = settings.database_url
if DATABASE_URL.startswith("sqlite"):
    sqlite_path = DATABASE_URL.removeprefix("sqlite:///")
    if sqlite_path != ":memory:":
        Path(sqlite_path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
connect_args = {"check_same_thread": False, "timeout": 30} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
if DATABASE_URL.startswith("sqlite"):

    @event.listens_for(engine, "connect")
    def enable_sqlite_foreign_keys(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def utc_now() -> datetime:
    return datetime.now(UTC)


class Report(Base):
    __tablename__ = "reports"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    case_id: Mapped[str] = mapped_column(String(20), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)
    reporter_name: Mapped[str] = mapped_column(String(120), default="Employee")
    reporter_sub: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    reporter_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    reason: Mapped[str] = mapped_column(Text, default="")
    concerns: Mapped[list[str]] = mapped_column(JSON, default=list)
    actions_taken: Mapped[list[str]] = mapped_column(JSON, default=list)
    filename: Mapped[str] = mapped_column(String(255))
    size_bytes: Mapped[int] = mapped_column(Integer)
    subject: Mapped[str] = mapped_column(String(998), default="(no subject)")
    from_name: Mapped[str] = mapped_column(String(255), default="")
    from_address: Mapped[str] = mapped_column(String(320), default="")
    reply_to: Mapped[str] = mapped_column(String(512), default="")
    return_path: Mapped[str] = mapped_column(String(512), default="")
    email_date: Mapped[str] = mapped_column(String(255), default="")
    authentication_results: Mapped[str] = mapped_column(Text, default="")
    body_text: Mapped[str] = mapped_column(Text, default="")
    links: Mapped[list[dict]] = mapped_column(JSON, default=list)
    attachments: Mapped[list[dict]] = mapped_column(JSON, default=list)
    findings: Mapped[list[dict]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(24), default="new", index=True)
    disposition: Mapped[str | None] = mapped_column(String(32), nullable=True)
    assignee: Mapped[str] = mapped_column(String(120), default="")
    raw_email: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    raw_email_key: Mapped[str | None] = mapped_column(String(512), nullable=True)

    notes: Mapped[list[Note]] = relationship(
        back_populates="report",
        cascade="all, delete-orphan",
        order_by="Note.created_at",
    )
    events: Mapped[list[Activity]] = relationship(
        back_populates="report",
        cascade="all, delete-orphan",
        order_by="Activity.created_at",
    )
    messages: Mapped[list[CaseMessage]] = relationship(
        back_populates="report",
        cascade="all, delete-orphan",
        order_by="CaseMessage.created_at",
    )


class Note(Base):
    __tablename__ = "notes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    report_id: Mapped[str] = mapped_column(ForeignKey("reports.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    author: Mapped[str] = mapped_column(String(120), default="Security analyst")
    body: Mapped[str] = mapped_column(Text)
    visibility: Mapped[str] = mapped_column(String(16), default="internal")

    report: Mapped[Report] = relationship(back_populates="notes")


class Activity(Base):
    __tablename__ = "activity"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    report_id: Mapped[str] = mapped_column(ForeignKey("reports.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    actor: Mapped[str] = mapped_column(String(120), default="System")
    action: Mapped[str] = mapped_column(String(255))

    report: Mapped[Report] = relationship(back_populates="events")


class CaseMessage(Base):
    __tablename__ = "case_messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    report_id: Mapped[str] = mapped_column(ForeignKey("reports.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)
    actor_sub: Mapped[str] = mapped_column(String(128))
    author: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(24))
    body: Mapped[str] = mapped_column(Text)

    report: Mapped[Report] = relationship(back_populates="messages")


def get_db() -> Generator:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
