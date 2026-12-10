"""Require RLS for tables reachable through Supabase's public Data API.

Revision ID: 0002_lock_down_data_api
Revises: 0001_reportdesk
"""

from alembic import op

revision = "0002_lock_down_data_api"
down_revision = "0001_reportdesk"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for table in ("reports", "notes", "activity", "case_messages"):
        op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for table in ("case_messages", "activity", "notes", "reports"):
        op.execute(f'ALTER TABLE "{table}" DISABLE ROW LEVEL SECURITY')
