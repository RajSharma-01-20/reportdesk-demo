import os
from pathlib import Path

os.environ["APP_ENV"] = "test"
os.environ["AUTH_MODE"] = "local"
os.environ["EMAIL_STORAGE"] = "database"
os.environ["DATABASE_URL"] = "sqlite:///./data/test-reportdesk.sqlite3"
os.environ["DEMO_SEED"] = "false"

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from app.db import Base, engine
from app.main import app

ANALYST = {"Authorization": "Bearer local-analyst"}
EMPLOYEE = {"Authorization": "Bearer local-employee"}


def reset_database() -> None:
    Base.metadata.drop_all(bind=engine)
    if inspect(engine).has_table("alembic_version"):
        with engine.begin() as connection:
            connection.execute(text("DROP TABLE alembic_version"))


@pytest.fixture()
def client():
    Path("data").mkdir(exist_ok=True)
    reset_database()
    with TestClient(app) as test_client:
        yield test_client
    reset_database()
