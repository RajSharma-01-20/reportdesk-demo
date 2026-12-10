"""Create the ReportDesk schema and upgrade the original local demo schema.

Revision ID: 0001_reportdesk
Revises:
"""

from alembic import op
from sqlalchemy import Column, LargeBinary, String, inspect

from app.db import Base

revision = "0001_reportdesk"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    if not inspector.has_table("reports"):
        Base.metadata.create_all(bind=bind)
        return

    report_columns = {column["name"]: column for column in inspector.get_columns("reports")}
    if "reporter_sub" not in report_columns:
        op.add_column("reports", Column("reporter_sub", String(128), nullable=True))
        op.create_index("ix_reports_reporter_sub", "reports", ["reporter_sub"])
    if "raw_email_key" not in report_columns:
        op.add_column("reports", Column("raw_email_key", String(512), nullable=True))
    raw_email = report_columns.get("raw_email")
    if raw_email is not None and not raw_email.get("nullable", True):
        with op.batch_alter_table("reports") as batch:
            batch.alter_column("raw_email", existing_type=LargeBinary(), nullable=True)
    Base.metadata.create_all(bind=bind, checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("ReportDesk schema changes are forward-only; restore a verified backup to roll back.")
