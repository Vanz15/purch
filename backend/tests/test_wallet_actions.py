import asyncio
import os
import sys

import pytest
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import rate_limit, wallet_actions, wallet_backend  # noqa: E402


@pytest.fixture
def wallet_db(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'wallet.db'}", future=True)
    with engine.begin() as conn:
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
        conn.execute(text(
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance, is_archived, color) VALUES "
            "(1, 'alice', 'GCash', 'Bank', 1500, 0, ''), "
            "(2, 'alice', 'Cash', 'Cash', 800, 0, ''), "
            "(3, 'alice', 'BDO', 'Bank', 2000, 0, ''), "
            "(4, 'bob', 'GCash', 'Bank', 999, 0, '')"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    monkeypatch.setattr(wallet_backend, "_available_cache", None)
    yield engine
    monkeypatch.setattr(wallet_backend, "_available_cache", None)


# --------------------------------------------------------------------------- #
# Local parser
# --------------------------------------------------------------------------- #
def test_parse_transfer_variants():
    p = wallet_actions.parse_wallet_action("transfer 500 from gcash to bdo", [])
    assert p["action"] == "transfer"
    assert p["amount"] == 500
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"
    assert wallet_actions.clean_hint(p["to_wallet_hint"]).lower() == "bdo"
    assert p["has_from"] is True

    p = wallet_actions.parse_wallet_action("please move ₱1,250.50 to my BDO from gcash", [])
    assert p["action"] == "transfer"
    assert p["amount"] == 1250.50
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"
    assert wallet_actions.clean_hint(p["to_wallet_hint"]).lower() == "bdo"

    p = wallet_actions.parse_wallet_action("send 2k from cash to gcash", [])
    assert p["amount"] == 2000
    assert p["has_from"] is True

    p = wallet_actions.parse_wallet_action("send 500 to Maria", [])
    assert p["action"] == "transfer"
    assert p["verb"] == "send"
    assert p["has_from"] is False


def test_parse_set_empty_adjust_create_rename():
    p = wallet_actions.parse_wallet_action("set gcash balance to 2500", [])
    assert (p["action"], p["amount"]) == ("set_balance", 2500)
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"

    p = wallet_actions.parse_wallet_action("gcash balance is now 2.5k", [])
    assert (p["action"], p["amount"]) == ("set_balance", 2500)

    p = wallet_actions.parse_wallet_action("set cash to zero", [])
    assert (p["action"], p["amount"]) == ("set_balance", 0)

    p = wallet_actions.parse_wallet_action("empty my GCash wallet", [])
    assert p["action"] == "empty"
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"

    p = wallet_actions.parse_wallet_action("drain savings to zero", [])
    assert p["action"] == "empty"

    p = wallet_actions.parse_wallet_action("add 500 to my savings", [])
    assert (p["action"], p["direction"], p["amount"]) == ("adjust", "add", 500)

    p = wallet_actions.parse_wallet_action("take 200 out of cash", [])
    assert (p["action"], p["direction"], p["amount"]) == ("adjust", "subtract", 200)

    p = wallet_actions.parse_wallet_action("withdraw 300 from gcash", [])
    assert (p["action"], p["direction"], p["amount"]) == ("adjust", "subtract", 300)

    p = wallet_actions.parse_wallet_action("create a wallet called BDO with 5000", [])
    assert p["action"] == "create"
    assert p["new_name"].lower() == "bdo"
    assert p["amount"] == 5000

    p = wallet_actions.parse_wallet_action("new wallet Shopee 300", [])
    assert (p["action"], p["new_name"], p["amount"]) == ("create", "Shopee", 300)

    p = wallet_actions.parse_wallet_action("create a wallet called GCash", [])
    assert p["action"] == "create"
    assert p["amount"] == 0
    assert p["wallet_type"] == "Bank"

    p = wallet_actions.parse_wallet_action("rename gcash to GCash", [])
    assert p["action"] == "rename"
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"
    assert p["new_name"] == "GCash"


def test_parser_ignores_non_wallet_messages():
    assert wallet_actions.parse_wallet_action("set food budget to 3000", []) is None
    assert wallet_actions.parse_wallet_action("clear my food budget", []) is None
    assert wallet_actions.parse_wallet_action("remove my food budget", []) is None
    assert wallet_actions.parse_wallet_action("coffee 150 gcash", []) is None
    assert wallet_actions.parse_wallet_action("how much is in gcash?", []) is None
    assert wallet_actions.parse_wallet_action("change coffee to 150", []) is None
    assert wallet_actions.parse_wallet_action("borrowed 250 from Aivan", []) is None
    assert wallet_actions.looks_like_wallet_command("set food budget to 3000", []) is False


# --------------------------------------------------------------------------- #
# wallet_backend.transfer
# --------------------------------------------------------------------------- #
def test_transfer_moves_money_and_writes_ledger(wallet_db):
    src, dst = wallet_backend.transfer("alice", 1, 3, 500)
    assert src["balance"] == 1000
    assert dst["balance"] == 2500
    with wallet_db.connect() as conn:
        rows = conn.execute(text(
            "SELECT wallet_id, amount_delta, entry_type FROM wallet_ledger ORDER BY id"
        )).fetchall()
    assert [(r[0], r[1], r[2]) for r in rows] == [
        (1, -500, "transfer_out"),
        (3, 500, "transfer_in"),
    ]


def test_transfer_rejects_insufficient_and_same_and_foreign(wallet_db):
    with pytest.raises(ValueError) as exc:
        wallet_backend.transfer("alice", 1, 3, 5000)
    assert "only has" in str(exc.value)
    with pytest.raises(ValueError):
        wallet_backend.transfer("alice", 1, 1, 100)
    with pytest.raises(ValueError):
        wallet_backend.transfer("alice", 1, 4, 100)  # bob's wallet
    assert wallet_backend.get_wallet("alice", 1)["balance"] == 1500


def test_wallet_matching_respects_word_boundaries():
    wallets = [
        {"id": 1, "name": "Cash", "wallet_type": "Cash", "balance": 100.0},
        {"id": 2, "name": "Gcash", "wallet_type": "Bank", "balance": 100.0},
    ]
    assert wallet_backend.match_wallet(wallets, "gcash")["name"] == "Gcash"
    assert wallet_backend.match_wallet(wallets, "gcash savings")["name"] == "Gcash"
    assert wallet_backend.detect_wallet_in_text(wallets, "log coffee 150 gcash")["name"] == "Gcash"
    assert wallet_backend.detect_wallet_in_text(wallets, "coffee 150 cash")["name"] == "Cash"


# --------------------------------------------------------------------------- #
# Chat handler
# --------------------------------------------------------------------------- #
def test_chat_wallet_actions_execute(wallet_db):
    def run(message, focus=""):
        return wallet_actions.run_wallet_command("alice", message, focus=focus)

    reply, changed, touched = run("transfer 500 from gcash to bdo")
    assert changed and "Moved ₱500.00" in reply and touched == "BDO"
    assert wallet_backend.get_wallet("alice", 1)["balance"] == 1000
    assert wallet_backend.get_wallet("alice", 3)["balance"] == 2500

    reply, changed, touched = run("set cash to 1000")
    assert changed and "Cash set to ₱1,000.00" in reply and touched == "Cash"
    assert wallet_backend.get_wallet("alice", 2)["balance"] == 1000

    reply, changed, touched = run("empty my gcash wallet")
    assert changed and "Emptied GCash" in reply and touched == "GCash"
    assert wallet_backend.get_wallet("alice", 1)["balance"] == 0

    reply, changed, touched = run("add 500 to savings")
    # No Savings wallet exists -> nothing changed, helpful reply.
    assert changed is False and "couldn't match" in reply.lower()

    reply, changed, touched = run("add 500 to bdo")
    assert changed and "Added ₱500.00 to BDO" in reply
    assert wallet_backend.get_wallet("alice", 3)["balance"] == 3000

    reply, changed, touched = run("take 200 out of bdo")
    assert changed and "Took ₱200.00 from BDO" in reply
    assert wallet_backend.get_wallet("alice", 3)["balance"] == 2800

    reply, changed, touched = run("create a wallet called Shopee with 300")
    assert changed and "Created wallet" in reply
    assert "Shopee" in reply
    with wallet_db.connect() as conn:
        row = conn.execute(text(
            "SELECT balance, wallet_type FROM wallets WHERE user_id='alice' AND name='Shopee'"
        )).first()
    assert row is not None and row[0] == 300

    reply, changed, touched = run("rename gcash to GCash Main")
    assert changed and "Renamed" in reply
    assert wallet_backend.get_wallet("alice", 1)["name"] == "GCash Main"

    # Non-wallet messages fall through untouched.
    reply, changed, touched = run("coffee 150 gcash")
    assert (reply, changed) == ("", False)
    reply, changed, touched = run("send 500 to Maria")
    assert (reply, changed) == ("", False)


def test_chat_wallet_action_errors_are_friendly(wallet_db):
    def run(message, focus=""):
        return wallet_actions.run_wallet_command("alice", message, focus=focus)

    reply, changed, touched = run("transfer 5000 from gcash to bdo")
    assert changed is False and "only has" in reply

    reply, changed, touched = run("transfer 100 from gcash to narnia")
    assert changed is False and "couldn't match" in reply.lower()

    reply, changed, touched = run("transfer 100 to bdo")
    assert changed is False and "From which wallet" in reply

    reply, changed, touched = run("take 5000 out of cash")
    assert changed is False and "only has" in reply

    reply, changed, touched = run("set food budget to 3000")
    assert (reply, changed) == ("", False)


# --------------------------------------------------------------------------- #
# Rate limit
# --------------------------------------------------------------------------- #
def test_rate_limit_windows():
    rate_limit.reset_all()
    now = 1_000_000.0
    for i in range(50):
        ok, usage = rate_limit.consume("alice", now + i)
        assert ok is True
    assert usage["used_5h"] == 50 and usage["remaining_5h"] == 0 and usage["blocked"] is True
    ok, usage = rate_limit.consume("alice", now + 60)
    assert ok is False
    assert usage["used_5h"] == 50
    # Bob is unaffected.
    ok, _ = rate_limit.consume("bob", now + 60)
    assert ok is True
    # 5 hours after the first ask a slot opens: the first two asks (now, now+1)
    # have aged out of the 5h window, so 48 old + 1 new = 49 in 5h, 51 in the day.
    ok, usage = rate_limit.consume("alice", now + rate_limit.WINDOW_5H + 1)
    assert ok is True
    assert usage["used_5h"] == 49 and usage["used_day"] == 51

    # Fill the day window with asks spread out beyond 5h.
    rate_limit.reset_all()
    start = 5_000_000.0
    for i in range(200):
        ok, usage = rate_limit.consume("carol", start + i * 400)
        assert ok, f"blocked early at {i}"
    assert usage["used_day"] == 200 and usage["blocked_by"] == "day"
    ok, usage = rate_limit.consume("carol", start + 200 * 400)
    assert ok is False
    msg = rate_limit.blocked_message(usage, start + 200 * 400)
    assert "daily" in msg.lower()
    rate_limit.reset_all()


def test_send_message_enforces_limit_and_skips_cached_retries(monkeypatch):
    from fastapi import HTTPException

    from app.routers import chat as chat_router

    rate_limit.reset_all()
    chat_router._reply_cache.clear()
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    monkeypatch.setattr(chat_router.backend, "bootstrap", lambda: None)
    monkeypatch.setattr(chat_router.backend, "ensure_user", lambda user_id: None)
    monkeypatch.setattr(chat_router.backend, "classify_alert", lambda text: "")
    monkeypatch.setattr(chat_router, "_debt_intent_reply", lambda user_id, prompt: "noted")

    req = chat_router.ChatRequest(message="lent 10 to Maria", client_request_id="same")
    reply = asyncio.run(chat_router.send_message(req, user_id="dave"))
    assert reply.usage["used_5h"] == 1
    # Same client_request_id retry is answered from cache and not counted.
    again = asyncio.run(chat_router.send_message(req, user_id="dave"))
    assert again.usage["used_5h"] == 1

    for i in range(49):
        r = chat_router.ChatRequest(message="hi", client_request_id=f"ask-{i}")
        asyncio.run(chat_router.send_message(r, user_id="dave"))
    blocked = chat_router.ChatRequest(message="hi", client_request_id="ask-over")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(chat_router.send_message(blocked, user_id="dave"))
    assert exc.value.status_code == 429
    assert "limit" in str(exc.value.detail).lower()
    snap = asyncio.run(chat_router.chat_usage(user_id="dave"))
    assert snap["used_5h"] == 50 and snap["blocked"] is True
    rate_limit.reset_all()
