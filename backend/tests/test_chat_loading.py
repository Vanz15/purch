"""Chat loading limits: full-thread guard, turn_count metadata, compact old traces."""
import asyncio
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.routers import chat as chat_router
from app.services import chat_store


def test_full_thread_chat_request_is_rejected_with_new_chat_guidance(monkeypatch):
    monkeypatch.setattr(chat_router.backend, "bootstrap", lambda: None)
    monkeypatch.setattr(chat_router.backend, "ensure_user", lambda uid: None)
    req = chat_router.ChatRequest(
        message="one more question",
        client_request_id="full-thread-req",
        thread_turn_count=chat_store.MAX_TURNS,
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(chat_router.send_message(req, user_id="alice"))
    assert exc.value.status_code == 409
    assert "start a new chat" in str(exc.value.detail).lower()


def _turns(n):
    return [
        {
            "id": f"t{i}",
            "active": 0,
            "versions": [
                {
                    "text": f"question {i}",
                    "answer": {
                        "text": f"answer {i}",
                        "trace": {"status": "done", "steps": [{"label": "Thinking"}]},
                    },
                }
            ],
        }
        for i in range(n)
    ]


class _Result:
    def __init__(self, row):
        self._row = row

    def first(self):
        return self._row

    def all(self):
        return [self._row] if self._row is not None else []


class _Conn:
    def __init__(self, rows, sqls):
        self._rows = list(rows)
        self._sqls = sqls

    def execute(self, stmt, params=None):
        self._sqls.append((str(stmt), params))
        return _Result(self._rows.pop(0) if self._rows else None)


class _Ctx:
    def __init__(self, rows, sqls):
        self._conn = _Conn(rows, sqls)

    def __enter__(self):
        return self._conn

    def __exit__(self, *a):
        return False


class _Engine:
    def __init__(self, rows):
        self._rows = rows
        self.sqls = []

    def connect(self):
        return _Ctx(self._rows, self.sqls)

    def begin(self):
        return _Ctx(self._rows, self.sqls)


def test_get_thread_returns_turn_count_and_drops_old_traces(monkeypatch):
    eng = _Engine([("thread000001", "Old chat", False, False, _turns(5), 100.0)])
    monkeypatch.setattr(chat_store, "_require_engine", lambda: eng)

    chat = chat_store.get_thread("alice", "thread000001")

    assert chat["turnCount"] == 5
    assert len(chat["turns"]) == 5
    # Only the newest 3 turns keep decorative trace payloads; all text stays.
    assert chat["turns"][0]["versions"][0]["answer"].get("trace") is None
    assert chat["turns"][1]["versions"][0]["answer"].get("trace") is None
    assert chat["turns"][3]["versions"][0]["answer"]["trace"]["status"] == "done"
    assert chat["turns"][4]["versions"][0]["text"] == "question 4"


def test_list_threads_reads_turn_count_column_not_turns_blob(monkeypatch):
    eng = _Engine([("thread000001", "Coffee", False, False, 5, 100.0)])
    monkeypatch.setattr(chat_store, "_require_engine", lambda: eng)
    monkeypatch.setattr(chat_store, "_has_turn_count", lambda _eng: True)

    rows = chat_store.list_threads("alice")

    sql = eng.sqls[0][0]
    assert "jsonb_array_length" not in sql
    assert "turn_count" in sql
    assert rows[0]["turnCount"] == 5


def test_upsert_thread_persists_turn_count(monkeypatch):
    eng = _Engine([(100.0,)])
    monkeypatch.setattr(chat_store, "_require_engine", lambda: eng)
    monkeypatch.setattr(chat_store, "_has_turn_count", lambda _eng: True)

    chat_store.upsert_thread("alice", "thread000001", "Chat", False, False, _turns(2))

    sql, params = eng.sqls[0]
    assert "turn_count" in sql
    assert params["turn_count"] == 2


def test_schema_statements_include_turn_count_backfill():
    joined = "\n".join(chat_store._SCHEMA_STATEMENTS)
    assert "turn_count" in joined
    assert "ADD COLUMN IF NOT EXISTS turn_count" in joined
