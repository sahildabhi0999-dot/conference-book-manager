from fastapi.testclient import TestClient


def test_health_is_public_and_reports_ok(client: TestClient) -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_does_not_require_authentication(client: TestClient) -> None:
    assert client.get("/health", headers={"Authorization": "Bearer garbage"}).status_code == 200
