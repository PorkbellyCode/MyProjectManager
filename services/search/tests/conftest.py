import pytest
from fastapi.testclient import TestClient

TOKEN = "test-token"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("SEARCH_SERVICE_TOKEN", TOKEN)
    from app.main import app

    return TestClient(app)


@pytest.fixture
def auth():
    return {"Authorization": f"Bearer {TOKEN}"}
