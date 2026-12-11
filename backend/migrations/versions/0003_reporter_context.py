"""Store structured employee context on reports.

Revision ID: 0003_reporter_context
Revises: 0002_lock_down_data_api
"""

from alembic import op
from sqlalchemy import Column, JSON, inspect, text

revision = "0003_reporter_context"
down_revision = "0002_lock_down_data_api"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("reports")}
    if "concerns" not in columns:
        op.add_column(
            "reports",
            Column("concerns", JSON(), nullable=False, server_default=text("'[]'")),
        )
    if "actions_taken" not in columns:
        op.add_column(
            "reports",
            Column("actions_taken", JSON(), nullable=False, server_default=text("'[]'")),
        )


def downgrade() -> None:
    op.drop_column("reports", "actions_taken")
    op.drop_column("reports", "concerns")
