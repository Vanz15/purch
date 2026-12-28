import asyncio

import pytest
from fastapi import HTTPException

from app.routers import chats as chats_router  # noqa: E402
from app.services import chat_store, rate_limit  # noqa: E402


def test_rate_limit_delegates_to_persistent_ledger_when_available(monkeypatch):
    monkeypatch.setattr(chat_store, "available", lambda: True)
    seen = {}

    def fake_consume(uid, now=None):
        seen["consume"] = uid
        return True, {"used_5h": 4, "blocked": False}

    monkeypatch.setattr(chat_store, "asks_consume", fake_consume)
    monkeypatch.setattr(
        chat_store,
        "asks_snapshot",
        lambda uid, now=None: {"used_5h": 9, "blocked": True, "uid": uid},
    )
    ok, snap = rate_limit.consume("alice", 1000.0)
    assert ok is True and seen["consume"] == "alice"
    assert snap["used_5h"] == 4
    # snapshot reads the durable per-account ledger too
    assert rate_limit.snapshot("alice", 1000.0) == {"used_5h": 9, "blocked": True, "uid": "alice"}


def test_rate_limit_falls_back_to_memory_when_store_unavailable(monkeypatch):
    monkeypatch.setattr(chat_store, "available", lambda: False)
    rate_limit.reset_all()
    ok, usage = rate_limit.consume("bob", 5000.0)
    assert ok is True and usage["used_5h"] == 1
    assert rate_limit.snapshot("bob", 5000.0)["used_5h"] == 1
    assert rate_limit.snapshot("carol", 5000.0)["used_5h"] == 0  # per account
    rate_limit.reset_all()


def test_chat_thread_routes_validate_and_scope(monkeypatch):
    monkeypatch.setattr(chat_store, "available", lambda: True)
    monkeypatch.setattr(
        chat_store,
        "list_threads",
        lambda uid: [{"id": "abcdef123456", "title": "Coffee", "pinned": False, "generating": False, "turnCount": 2, "updatedAt": 123}],
    )
    res = asyncio.run(chats_router.list_chats(user_id="alice"))
    assert res["chats"][0]["title"] == "Coffee"

    def fake_upsert(uid, tid, title, pinned, gen, turns):
        if tid == "otheruser001":
            raise chat_store.ThreadOwnedByOtherUser()
        return {"id": tid, "updatedAt": 1700000000000}

    monkeypatch.setattr(chat_store, "upsert_thread", fake_upsert)
    saved = asyncio.run(
        chats_router.save_chat("abc12345", chats_router.ThreadSave(title="Coffee", turns=[{"id": "t1"}]), user_id="alice")
    )
    assert saved["ok"] is True and saved["updatedAt"] == 1700000000000

    with pytest.raises(HTTPException) as exc:
        asyncio.run(chats_router.save_chat("otheruser001", chats_router.ThreadSave(turns=[]), user_id="bob"))
    assert exc.value.status_code == 409

    with pytest.raises(HTTPException) as exc2:
        asyncio.run(chats_router.save_chat("bad id!", chats_router.ThreadSave(), user_id="bob"))
    assert exc2.value.status_code == 404

    too_many = [{"id": str(i)} for i in range(chat_store.MAX_TURNS + 1)]
    with pytest.raises(HTTPException) as exc3:
        asyncio.run(chats_router.save_chat("abc12345", chats_router.ThreadSave(turns=too_many), user_id="alice"))
    assert exc3.value.status_code == 422

    deleted = {}
    monkeypatch.setattr(chat_store, "delete_thread", lambda uid, tid: deleted.update(uid=uid, tid=tid) or True)
    out = asyncio.run(chats_router.delete_chat("abc12345", user_id="alice"))
    assert out["deleted"] is True and deleted == {"uid": "alice", "tid": "abc12345"}


def test_ensure_schema_isolates_each_ddl_statement():
    # One failing statement (e.g. RLS policy when not table owner) must not
    # abort the transaction that creates the tables.
    executed = []

    class _Conn:
        def execute(self, stmt):
            if len(executed) == 3:
                executed.append("FAILED")
                raise RuntimeError("must be owner of table")
            executed.append("ok")

    class _Ctx:
        def __enter__(self):
            return _Conn()

        def __exit__(self, *a):
            return False

    class _Engine:
        def begin(self):
            return _Ctx()

    assert chat_store.ensure_schema(_Engine()) is True
    assert executed == ["ok", "ok", "ok", "FAILED"] + ["ok"] * (len(chat_store._SCHEMA_STATEMENTS) - 4)


def test_chat_thread_routes_report_503_until_migrated(monkeypatch):
    monkeypatch.setattr(chat_store, "available", lambda: False)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(chats_router.list_chats(user_id="alice"))
    assert exc.value.status_code == 503
    assert "migration" in str(exc.value.detail).lower() or "migrations" in str(exc.value.detail).lower()
