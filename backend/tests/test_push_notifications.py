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
