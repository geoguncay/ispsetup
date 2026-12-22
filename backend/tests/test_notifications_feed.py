"""Feed de notificaciones: campana y centro comparten lista; abrirlas marca todo como leído."""
from datetime import datetime, timedelta, timezone

from app.models.alert import AlertEvent
from app.models.user import User
from tests.test_alerts import NOW, Session, _db, _headers, client  # noqa: F401


def _event(db, key: str, title: str, resolved: bool = False) -> AlertEvent:
    ev = AlertEvent(
        alert_type="ap_down", severity="critical", entity_type="AccessPoint", entity_id=key,
        entity_name=f"AP {key}", dedup_key=key, title=title,
        started_at=NOW, last_seen_at=NOW, resolved_at=NOW + timedelta(minutes=5) if resolved else None,
    )
    db.add(ev)
    db.commit()
    return ev


def _admin_created_before_events(db) -> None:
    # El usuario de prueba se crea "hoy"; los eventos son de NOW, así que los llevamos al pasado.
    admin = db.query(User).filter(User.email == "admin@test.com").one()
    admin.created_at = NOW - timedelta(days=1)
    db.commit()


def test_feed_counts_unread_and_mark_read_clears_bell_and_list(client, _db):  # noqa: F811
    db = Session()
    _admin_created_before_events(db)
    _event(db, "AP-1", "AP caído")
    _event(db, "AP-2", "AP recuperado", resolved=True)
    h = _headers(client)

    feed = client.get("/api/alerts/feed", headers=h).json()
    assert feed["total"] == 2
    assert feed["unread_count"] == 2
    assert all(item["unread"] for item in feed["items"])

    listed = client.get("/api/alerts/events", headers=h, params={"state": "all"}).json()
    assert listed["total"] == 2
    assert all(item["unread"] for item in listed["items"])

    marked = client.post("/api/alerts/feed/read", headers=h)
    assert marked.status_code == 200
    assert marked.json()["unread_count"] == 0

    feed = client.get("/api/alerts/feed", headers=h).json()
    assert feed["unread_count"] == 0
    assert feed["total"] == 2
    assert not any(item["unread"] for item in feed["items"])


def test_new_change_after_reading_is_unread_again(client, _db):  # noqa: F811
    db = Session()
    _admin_created_before_events(db)
    ev = _event(db, "AP-3", "AP caído")
    h = _headers(client)
    client.post("/api/alerts/feed/read", headers=h)
    assert client.get("/api/alerts/feed", headers=h).json()["unread_count"] == 0

    # Se recupera después de la última lectura: vuelve a contar como no leído.
    ev = db.get(AlertEvent, ev.id)
    ev.resolved_at = datetime.now(timezone.utc) + timedelta(minutes=1)
    db.commit()
    feed = client.get("/api/alerts/feed", headers=h).json()
    assert feed["unread_count"] == 1
