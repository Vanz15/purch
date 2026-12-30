"""Web Push: VAPID keys, payload delivery, subscription cleanup, API routes."""
import asyncio
import json
import os
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.routers import push as push_router  # noqa: E402
from app.services import push_notifications  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_keys(monkeypatch):
    monkeypatch.setattr(push_notifications, "_keys_cache", None)
    monkeypatch.delenv("VAPID_PRIVATE_KEY", raising=False)
    monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)


def test_generate_keypair_is_valid_p256():
    pub, pem = push_notifications._generate_keypair()
    assert len(pub) >= 80
    assert pem.startswith("-----BEGIN PRIVATE KEY-----")
    from cryptography.hazmat.primitives import serialization

    key = serialization.load_pem_private_key(pem.encode("ascii"), password=None)
    raw = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    import base64

    assert base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") == pub


def test_send_push_payload_and_headers(monkeypatch):
    captured = {}

    def fake_webpush(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(status_code=201)

    monkeypatch.setattr(push_notifications, "webpush", fake_webpush)
    monkeypatch.setattr(push_notifications, "get_vapid_keys", lambda: ("PUBKEY", "PEMKEY"))
    monkeypatch.setattr(push_notifications, "_vapid_signer", lambda pem: "SIGNER")
    sub = {"endpoint": "https://push.example/abc", "p256dh": "p256", "auth": "auth"}
    out = push_notifications.send_push(sub, {"title": "Food budget at 85%", "body": "₱850 of ₱1,000", "url": "/home", "tag": "budget-Food-80"})
    assert out == "ok"
    assert captured["subscription_info"]["endpoint"] == "https://push.example/abc"
    assert captured["vapid_private_key"] == "SIGNER"
    assert captured["vapid_claims"]["sub"].startswith("mailto:")
    payload = json.loads(captured["data"])
    assert payload["title"] == "Food budget at 85%"
    assert payload["url"] == "/home"


def test_send_push_gone_on_410_and_soft_error(monkeypatch):
    monkeypatch.setattr(push_notifications, "get_vapid_keys", lambda: ("PUBKEY", "PEMKEY"))
    monkeypatch.setattr(push_notifications, "_vapid_signer", lambda pem: "SIGNER")

    def gone(**kwargs):
        raise push_notifications.WebPushException("gone", response=SimpleNamespace(status_code=410))

    monkeypatch.setattr(push_notifications, "webpush", gone)
    assert push_notifications.send_push({"endpoint": "https://push.example/x", "p256dh": "p", "auth": "a"}, {"title": "x"}) == "gone"

    def boom(**kwargs):
        raise RuntimeError("network down")

    monkeypatch.setattr(push_notifications, "webpush", boom)
    assert push_notifications.send_push({"endpoint": "https://push.example/x", "p256dh": "p", "auth": "a"}, {"title": "x"}) == "error"


def test_notify_user_counts_and_removes_gone(monkeypatch):
    subs = [
        {"endpoint": "https://push.example/ok", "p256dh": "p", "auth": "a"},
        {"endpoint": "https://push.example/gone", "p256dh": "p", "auth": "a"},
        {"endpoint": "https://push.example/err", "p256dh": "p", "auth": "a"},
    ]
    results = iter(["ok", "gone", "error"])
    removed = []
    monkeypatch.setattr(push_notifications, "list_subscriptions", lambda uid: subs)
    monkeypatch.setattr(push_notifications, "send_push", lambda sub, payload: next(results))
    monkeypatch.setattr(push_notifications, "_remove_endpoint", lambda ep: removed.append(ep))
    out = push_notifications.notify_user("alice", "Title", "Body")
    assert out == {"sent": 1, "failed": 1, "removed": 1}
    assert removed == ["https://push.example/gone"]


def test_welcome_notification_copy(monkeypatch):
    captured = {}

    def fake_notify(uid, title, body, url="/home", tag="purch"):
        captured.update(uid=uid, title=title, body=body, url=url, tag=tag)
        return {"sent": 1, "failed": 0, "removed": 0}

    monkeypatch.setattr(push_notifications, "notify_user", fake_notify)
    out = push_notifications.send_test("alice")
    assert out["sent"] == 1
    assert captured["title"] == "Welcome to Purch"
    assert captured["tag"] == "purch-welcome"
    assert "Purch test notification" not in captured["title"]
    assert "From Purch" not in f"{captured['title']} {captured['body']}"


def test_due_reminder_times_window_and_midnight():
    from datetime import datetime, timezone

    # 12:05 UTC = 20:05 Asia/Manila
    now = datetime(2026, 12, 30, 12, 5, tzinfo=timezone.utc)
    assert push_notifications.due_reminder_times(["20:00", "08:00", "20:30", "19:30"], "Asia/Manila", now) == [
        ("2026-12-30", "20:00")
    ]
    # 16:05 UTC = 00:05 next day in Manila; 23:55 yesterday is still due.
    after_midnight = datetime(2026, 12, 30, 16, 5, tzinfo=timezone.utc)
    assert push_notifications.due_reminder_times(["23:55", "00:10"], "Asia/Manila", after_midnight) == [
        ("2026-12-30", "23:55")
    ]


def test_run_due_reminders_sends_once_and_skips_silent_users(monkeypatch):
    from datetime import datetime, timezone

    profiles = [
        ("alice", {"reminder_times": ["20:00", "20:05"], "timezone": "Asia/Manila"}),
        ("bob", {"reminder_times": ["20:00"], "timezone": "Asia/Manila"}),
        ("carol", {"reminder_times": ["12:00"], "timezone": "Asia/Manila"}),
    ]
    inserted: set[tuple[str, str, str]] = set()
    notified = []

    class _Res:
        def __init__(self, row):
            self.row = row

        def all(self):
            return self.row

        def first(self):
            return self.row

    class _Conn:
        def __init__(self, kind):
            self.kind = kind

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, stmt, params=None):
            sql = str(stmt)
            if self.kind == "connect":
                if "FROM user_profiles" in sql:
                    return _Res(profiles)
                return _Res(None)
            key = (params["uid"], params["d"], params["t"])
            if key in inserted:
                return _Res(None)
            inserted.add(key)
            return _Res((params["t"],))

    class _Engine:
        def connect(self):
            return _Conn("connect")

        def begin(self):
            return _Conn("begin")

    monkeypatch.setattr(push_notifications, "_engine", lambda: _Engine())
    monkeypatch.setattr(push_notifications, "ensure_schema", lambda: True)
    monkeypatch.setattr(push_notifications, "list_subscriptions", lambda uid: [{"endpoint": "https://push.example/a"}] if uid == "alice" else [])
    monkeypatch.setattr(push_notifications, "notify_user", lambda uid, title, body, url="/home", tag="purch": notified.append((uid, title, body, url, tag)) or {"sent": 1})

    now = datetime(2026, 12, 30, 12, 5, tzinfo=timezone.utc)  # 20:05 Manila
    out = push_notifications.run_due_reminders(now_utc=now, window_minutes=20)
    # 20:00 and 20:05 are both due for alice; bob has no subscription; carol is not due.
    assert out["due"] == 3 and out["sent"] == 2 and out["skipped"] == 1
    assert [n[0] for n in notified] == ["alice", "alice"]
    assert notified[0][1] == "Log Reminder: Time to Log Your Transactions"
    assert notified[0][3] == "/log?add=1"

    notified.clear()
    again = push_notifications.run_due_reminders(now_utc=now, window_minutes=20)
    assert again["sent"] == 0 and notified == []  # deduped


def test_last_reminder_skips_when_day_done_and_other_users_get_no_spend_prompt(monkeypatch):
    from datetime import datetime, timezone

    profiles = [
        ("alice", {"reminder_times": ["08:00", "20:00"], "timezone": "Asia/Manila", "checkins": []}),
        ("bob", {"reminder_times": ["20:00"], "timezone": "Asia/Manila", "checkins": ["2026-12-30"]}),
        ("carol", {"reminder_times": ["20:00"], "timezone": "Asia/Manila", "checkins": []}),
        ("dave", {"reminder_times": ["19:50"], "timezone": "Asia/Manila", "checkins": []}),
        ("erin", {"reminder_times": ["20:00", "21:00"], "timezone": "Asia/Manila", "checkins": []}),
    ]
    tx_uids = {"carol"}
    inserted: set[tuple[str, str, str]] = set()
    notified: list[tuple] = []

    class _Res:
        def __init__(self, row):
            self.row = row

        def all(self):
            return self.row if isinstance(self.row, list) else ([] if self.row is None else [self.row])

        def first(self):
            return self.row if not isinstance(self.row, list) else (self.row[0] if self.row else None)

    class _Conn:
        def __init__(self, kind):
            self.kind = kind

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, stmt, params=None):
            sql = str(stmt)
            if self.kind == "connect":
                if "FROM user_profiles" in sql:
                    return _Res(profiles)
                if "FROM transactions" in sql:
                    return _Res((1,) if params["uid"] in tx_uids else None)
                return _Res(None)
            key = (params["uid"], params["d"], params["t"])
            if key in inserted:
                return _Res(None)
            inserted.add(key)
            return _Res((params["t"],))

    class _Engine:
        def connect(self):
            return _Conn("connect")

        def begin(self):
            return _Conn("begin")

    monkeypatch.setattr(push_notifications, "_engine", lambda: _Engine())
    monkeypatch.setattr(push_notifications, "ensure_schema", lambda: True)
    monkeypatch.setattr(push_notifications, "list_subscriptions", lambda uid: [{"endpoint": f"https://push.example/{uid}"}])
    monkeypatch.setattr(
        push_notifications,
        "notify_user",
        lambda uid, title, body, url="/home", tag="purch": notified.append((uid, title, body, url, tag)) or {"sent": 1},
    )

    now = datetime(2026, 12, 30, 12, 5, tzinfo=timezone.utc)  # 20:05 Manila
    out = push_notifications.run_due_reminders(now_utc=now, window_minutes=20)
    assert out["due"] == 5
    assert out["sent"] == 3
    assert out["skipped"] == 2
    by_uid = {n[0]: n for n in notified}
    assert set(by_uid) == {"alice", "dave", "erin"}

    # Last reminder, nothing logged today -> No-Spend Day prompt opens Home card.
    assert by_uid["alice"][1] == "Last Reminder: Log Today or Confirm No-Spend Day"
    assert "Confirm a No-Spend Day" in by_uid["alice"][2]
    assert by_uid["alice"][3] == "/home#logging-activity"
    assert by_uid["alice"][4].startswith("no-spend-reminder-")

    # Last reminder scheduled before 8 PM says check-in opens at 8 PM.
    assert "opens at 8:00 PM" in by_uid["dave"][2]
    assert by_uid["dave"][3] == "/home#logging-activity"

    # Earlier reminder stays the normal Log reminder.
    assert by_uid["erin"][1] == "Log Reminder: Time to Log Your Transactions"
    assert by_uid["erin"][3] == "/log?add=1"


def test_reminder_cron_endpoint_secret(monkeypatch):
    monkeypatch.setenv("REMINDER_CRON_SECRET", "topsecret")
    monkeypatch.setattr(push_notifications, "run_due_reminders", lambda: {"ok": True, "sent": 2})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(push_router.push_run_reminders(x_cron_secret="wrong"))
    assert exc.value.status_code == 401
    assert asyncio.run(push_router.push_run_reminders(x_cron_secret="topsecret"))["sent"] == 2

    monkeypatch.delenv("REMINDER_CRON_SECRET", raising=False)
    assert asyncio.run(push_router.push_run_reminders(x_cron_secret=None))["ok"] is True


def test_profile_reminder_times_validation():
    from app.routers import profile as profile_router

    out = profile_router.clean_profile({"reminder_times": ["20:00", "8:05", "20:00"]})
    assert out["reminder_times"] == ["08:05", "20:00"]
    assert profile_router.clean_profile({})["reminder_times"] == []
    with pytest.raises(ValueError):
        profile_router.clean_profile({"reminder_times": ["25:00"]})
    with pytest.raises(ValueError):
        profile_router.clean_profile({"reminder_times": ["8am"]})


def test_push_routes_validate_and_subscribe(monkeypatch):
    monkeypatch.setattr(push_notifications, "get_public_key", lambda: "PUBKEY")
    saved = {}
    monkeypatch.setattr(push_notifications, "save_subscription", lambda uid, ep, p, a: saved.update(uid=uid, ep=ep, p=p, a=a) or True)
    monkeypatch.setattr(push_notifications, "remove_subscription", lambda uid, ep: saved.update(removed=(uid, ep)) or True)

    key = asyncio.run(push_router.push_key(user_id="alice"))
    assert key == {"publicKey": "PUBKEY", "supported": True}

    body = push_router.PushSubscribe(endpoint="https://push.example/abc", keys=push_router.PushKeys(p256dh="p" * 20, auth="a" * 12))
    assert asyncio.run(push_router.push_subscribe(body, user_id="alice")) == {"ok": True}
    assert saved["uid"] == "alice" and saved["ep"] == "https://push.example/abc"

    bad = push_router.PushSubscribe(endpoint="http://insecure.example/x", keys=push_router.PushKeys(p256dh="p" * 20, auth="a" * 12))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(push_router.push_subscribe(bad, user_id="alice"))
    assert exc.value.status_code == 400

    assert asyncio.run(push_router.push_unsubscribe(push_router.PushUnsubscribe(endpoint="https://push.example/abc"), user_id="alice")) == {"ok": True}
    assert saved["removed"] == ("alice", "https://push.example/abc")


def test_push_test_route_requires_subscription_and_reports_sent(monkeypatch):
    monkeypatch.setattr(push_notifications, "list_subscriptions", lambda uid: [])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(push_router.push_test(user_id="alice"))
    assert exc.value.status_code == 400

    monkeypatch.setattr(push_notifications, "list_subscriptions", lambda uid: [{"endpoint": "https://push.example/a"}])
    monkeypatch.setattr(push_notifications, "send_test", lambda uid: {"sent": 1, "failed": 0, "removed": 0})
    out = asyncio.run(push_router.push_test(user_id="alice"))
    assert out["ok"] is True and out["sent"] == 1
