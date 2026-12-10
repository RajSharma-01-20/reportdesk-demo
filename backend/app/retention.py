from __future__ import annotations

import argparse
import logging
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import Report, SessionLocal, utc_now
from .storage import delete_original

logger = logging.getLogger("reportdesk.retention")


def purge_expired(db: Session, *, dry_run: bool = False) -> int:
    cutoff = utc_now() - timedelta(days=settings.retention_days)
    reports = db.scalars(select(Report).where(Report.created_at < cutoff)).all()
    if dry_run:
        return len(reports)

    # Remove private message objects first. If S3 is unavailable, keep the database
    # rows so a later run can safely retry the purge.
    for report in reports:
        if report.raw_email_key:
            delete_original(report.raw_email_key)
    for report in reports:
        db.delete(report)
    db.commit()
    return len(reports)


def main() -> None:
    parser = argparse.ArgumentParser(description="Delete ReportDesk cases older than RETENTION_DAYS.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Count expired cases without deleting them.",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    from .main import _migrate

    _migrate()
    with SessionLocal() as db:
        count = purge_expired(db, dry_run=args.dry_run)
    action = "would be deleted" if args.dry_run else "deleted"
    logger.info("%s reports %s (retention_days=%s)", count, action, settings.retention_days)


if __name__ == "__main__":
    main()
