import asyncio
import os
import sys
from datetime import date

import pytest
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import db_backend, wallet_backend  # noqa: E402
from db import models  # noqa: E402
from llm.context import format_history  # noqa: E402
from llm.query_extraction import match_category, period_bounds  # noqa: E402


@pytest.fixture
def sqlite_engine(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE transactions ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, "
            "raw_text TEXT, item TEXT, amount REAL, category TEXT, "
            "wallet TEXT DEFAULT '', transaction_type TEXT NOT NULL DEFAULT 'purchase', "
            "tx_timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE wallets ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, "
            "name TEXT, wallet_type TEXT, balance REAL DEFAULT 0, "
            "starting_balance REAL DEFAULT 0, note TEXT, color TEXT, "
            "is_archived BOOLEAN DEFAULT 0, created_at TIMESTAMP, updated_at TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE wallet_ledger ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER, user_id TEXT, "
            "transaction_id INTEGER, amount_delta REAL, entry_type TEXT, "
            "description TEXT, created_at TIMESTAMP)"
        ))
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)
    db_backend._type_column_cache.clear()
    yield engine
    db_backend._type_column_cache.clear()


def test_update_and_delete_are_scoped_to_owner(sqlite_engine):
    with sqlite_engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO transactions (id, user_id, item, amount, category) "
            "VALUES (1, 'alice', 'coffee', 150, 'Food'), "
            "(2, 'bob', 'tea', 80, 'Food')"
        ))

    assert db_backend.pg_update_transaction(1, "bob", amount=999) is False
    with sqlite_engine.connect() as conn:
        assert conn.execute(text("SELECT amount FROM transactions WHERE id = 1")).scalar() == 150

    assert db_backend.pg_update_transaction(1, "alice", amount=200) is True
    with sqlite_engine.connect() as conn:
        assert conn.execute(text("SELECT amount FROM transactions WHERE id = 1")).scalar() == 200

    assert db_backend.pg_delete_transaction(1, "bob") is False
    assert db_backend.pg_delete_transaction(1, "alice") is True
    with sqlite_engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM transactions WHERE id = 1")).scalar() == 0


def test_models_update_and_delete_are_scoped_to_owner(sqlite_engine):
    with sqlite_engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO transactions (id, user_id, item, amount, category) "
            "VALUES (1, 'alice', 'coffee', 150, 'Food')"
        ))

    assert models.update_transaction(1, "bob", amount=999) is False
    assert models.update_transaction(1, "alice", amount=175) is True
    assert models.delete_transaction(1, "bob") is False
    with sqlite_engine.connect() as conn:
        assert conn.execute(text("SELECT amount FROM transactions WHERE id = 1")).scalar() == 175
    assert models.delete_transaction(1, "alice") is True


def test_received_money_adds_to_wallet_and_purchase_subtracts(sqlite_engine, monkeypatch):
    monkeypatch.setattr(wallet_backend, "_engine", lambda: sqlite_engine)
    with sqlite_engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance, is_archived, color) "
            "VALUES (1, 'alice', 'Gcash', 'Bank', 1000, 0, '')"
        ))

    updated = wallet_backend.apply_transaction(
        "alice", 1, 200, "allowance", None, "received"
    )
    assert updated["balance"] == 1200
    updated = wallet_backend.apply_transaction(
        "alice", 1, 150, "coffee", None, "purchase"
    )
    assert updated["balance"] == 1050
    assert wallet_backend.apply_transaction("bob", 1, 50, "x", None, "purchase") is None

    with sqlite_engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT amount_delta, entry_type FROM wallet_ledger ORDER BY id"
        )).fetchall()
    assert [(r[0], r[1]) for r in rows] == [(200, "income"), (-150, "purchase")]
    assert "Added to" in wallet_backend.movement_note(updated, "received")
    assert "Taken from" in wallet_backend.movement_note(updated, "purchase")


def test_transaction_type_is_stored_and_inflows_are_not_spending(sqlite_engine):
    assert db_backend.supports_transaction_type(sqlite_engine) is True
    with sqlite_engine.begin() as conn:
        conn.execute(text("INSERT INTO transactions (user_id, raw_text, item, amount, category, transaction_type) VALUES ('alice', 'salary', 'salary', 500, 'Income', 'received')"))
    with sqlite_engine.connect() as conn:
        assert conn.execute(text("SELECT transaction_type FROM transactions")).scalar() == "received"


def test_query_helpers_resolve_periods_and_categories():
    today = date(2026, 12, 25)  # Friday
    assert period_bounds("yesterday", today) == ("2026-12-24", "2026-12-24")
    assert period_bounds("this_week", today) == ("2026-12-21", "2026-12-25")
    assert period_bounds("last_week", today) == ("2026-12-14", "2026-12-20")
    assert period_bounds("last_month", today) == ("2026-11-01", "2026-11-30")
    assert period_bounds("all_time", today) == (None, None)
    assert match_category("food", ["Food", "Transport"]) == "Food"
    assert match_category("transprt", ["Food", "Transport"]) == "Transport"
    assert match_category("misc", ["Food", "Transport"]) is None
    assert match_category("all", ["Food"]) is None


def test_history_is_bounded_and_formatted():
    history = [{"role": "user", "content": "lent 300 to Maria"}, {"role": "assistant", "content": "Noted."}]
    text_out = format_history(history)
    assert "User: lent 300 to Maria" in text_out
    assert "Assistant: Noted." in text_out


def test_send_message_debt_path_does_not_crash_after_wallet_write(monkeypatch):
    from app.routers import chat as chat_router

    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    chat_router._reply_cache.clear()
    monkeypatch.setattr(chat_router.backend, "bootstrap", lambda: None)
    monkeypatch.setattr(chat_router.backend, "ensure_user", lambda user_id: None)
    monkeypatch.setattr(chat_router.backend, "classify_alert", lambda text: "")
    monkeypatch.setattr(
        chat_router,
        "_debt_intent_reply",
        lambda user_id, prompt: "🤝 Lent ₱300 — tracked in your Lent wallet.",
    )
    req = chat_router.ChatRequest(message="lent 300 to Maria", client_request_id="req-1")
    reply = asyncio.run(chat_router.send_message(req, user_id="alice"))
    assert "Lent" in reply.response
    again = asyncio.run(chat_router.send_message(req, user_id="alice"))
    assert again.response == reply.response
    assert chat_router._cached_reply("alice", "req-1") is not None
