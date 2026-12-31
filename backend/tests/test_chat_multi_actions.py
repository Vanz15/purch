"""End-to-end chat tests for multi-request handling + edge cases.

Seam: `POST /api/chat` (send_message) and `/api/chat/choose-wallet` with the
real agent graph, real wallet_actions parsing, and a SQLite wallet store.
Only the LLM boundary (decompose / wallet extraction / transaction extraction)
is stubbed so each test pins one behavior.
"""
import asyncio
import os
import sys

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import rate_limit, wallet_actions, wallet_backend  # noqa: E402


@pytest.fixture
def chat_env(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'chat.db'}", future=True)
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
            "(1, 'alice', 'Gcash', 'Bank', 1500, 0, ''), "
            "(2, 'alice', 'Cash', 'Cash', 800, 0, ''), "
            "(3, 'alice', 'BDO', 'Bank', 2000, 0, ''), "
            "(4, 'alice', 'Gotyme', 'Bank', 500, 0, ''), "
            "(5, 'alice', 'On Hand', 'Cash', 300, 0, ''), "
            "(6, 'bob', 'Gcash', 'Bank', 999, 0, '')"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    monkeypatch.setattr(wallet_backend, "_available_cache", None)

    import agent.graph as graph  # noqa: E402
    import agent.nodes as agent_nodes  # noqa: E402
    import db.models as db_models  # noqa: E402
    from app.routers import chat as chat_router  # noqa: E402
    from app.services import db_backend, wallet_llm  # noqa: E402

    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    rate_limit.reset_all()
    chat_router._reply_cache.clear()
    monkeypatch.setattr(chat_router.backend, "bootstrap", lambda: None)
    monkeypatch.setattr(chat_router.backend, "ensure_user", lambda user_id: None)
    monkeypatch.setattr(chat_router.backend, "classify_alert", lambda text: "")
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)
    monkeypatch.setattr(agent_nodes, "generate_comment", lambda *a, **k: "")
    monkeypatch.setattr(agent_nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(db_models, "get_budget", lambda *a, **k: None)
    monkeypatch.setattr(db_models, "get_month_spent", lambda *a, **k: 0)
    monkeypatch.setattr(db_backend, "get_engine", lambda: (_ for _ in ()).throw(RuntimeError("no tx table")))
    monkeypatch.setattr(wallet_llm, "extract_wallet_reference", lambda message: "")

    env = {
        "engine": engine,
        "graph": graph,
        "nodes": agent_nodes,
        "chat": chat_router,
        "wallet_llm": wallet_llm,
        "no_llm_wallet_action": lambda *a, **k: (_ for _ in ()).throw(AssertionError("wallet LLM should not be needed")),
    }
    yield env
    monkeypatch.setattr(wallet_backend, "_available_cache", None)
    rate_limit.reset_all()


def _ask(env, message, client_request_id="req-1"):
    req = env["chat"].ChatRequest(message=message, client_request_id=client_request_id)
    return asyncio.run(env["chat"].send_message(req, user_id="alice"))


def _bal(env, name):
    with env["engine"].connect() as conn:
        return conn.execute(text("SELECT balance FROM wallets WHERE user_id='alice' AND name=:n"), {"n": name}).scalar()


def _script_decompose(env, monkeypatch, actions):
    monkeypatch.setattr(env["graph"], "plan_turn", lambda user_id, message, history=None: (None, actions))


# --------------------------------------------------------------------------- #
# Multi-step wallet management
# --------------------------------------------------------------------------- #
def test_multi_step_reset_then_followup_then_other_wallet(chat_env, monkeypatch):
    # The exact message from the bug report: three steps, middle one has no wallet name.
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "reset Gcash to 0"},
        {"action_type": "wallet_action", "raw_segment": "make the value 39.36 pesos"},
        {"action_type": "wallet_action", "raw_segment": "set Gotyme to 1029.74"},
    ])
    seen = {}

    def fake_extract(message, wallets=None, focus_hint=""):
        seen["message"] = message
        seen["focus"] = focus_hint
        # LLM leaves the wallet unnamed (a pronoun-like follow-up) — the agent
        # must resolve it from the wallet in focus (Gcash).
        return {
            "is_wallet_action": True, "action": "set_balance", "wallet_hint": "",
            "to_wallet_hint": "", "new_name": "", "amount": 39.36,
            "amount_stated": True, "adjust_direction": "none", "wallet_type": "none",
        }

    monkeypatch.setattr(chat_env["wallet_llm"], "extract_wallet_action", fake_extract)
    reply = _ask(chat_env, "reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74")
    assert seen["message"] == "make the value 39.36 pesos"
    assert "gcash" in seen["focus"].lower()
    assert _bal(chat_env, "Gcash") == pytest.approx(39.36)
    assert _bal(chat_env, "Gotyme") == pytest.approx(1029.74)
    # Every step is reported, in order.
    r = reply.response
    assert r.index("Gcash") < r.index("39.36") < r.index("Gotyme")
    assert "0.00" in r and "1,029.74" in r


def test_unsplit_wallet_segment_is_split_and_sequenced(chat_env, monkeypatch):
    # Even if the decomposer hands the whole sentence over as one wallet_action,
    # the wallet handler splits it and keeps the subject across clauses.
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74"},
    ])

    def fake_extract(message, wallets=None, focus_hint=""):
        assert message == "make the value 39.36 pesos"
        return {
            "is_wallet_action": True, "action": "set_balance", "wallet_hint": "",
            "to_wallet_hint": "", "new_name": "", "amount": 39.36,
            "amount_stated": True, "adjust_direction": "none", "wallet_type": "none",
        }

    monkeypatch.setattr(chat_env["wallet_llm"], "extract_wallet_action", fake_extract)
    reply = _ask(chat_env, "reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74")
    assert _bal(chat_env, "Gcash") == pytest.approx(39.36)
    assert _bal(chat_env, "Gotyme") == pytest.approx(1029.74)
    assert "Gotyme" in reply.response and "1,029.74" in reply.response


def test_transfer_and_empty_in_one_message(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "transfer 500 from Gcash to BDO"},
        {"action_type": "wallet_action", "raw_segment": "empty my cash wallet"},
    ])
    reply = _ask(chat_env, "transfer 500 from Gcash to BDO and empty my cash wallet")
    assert _bal(chat_env, "Gcash") == pytest.approx(1000)
    assert _bal(chat_env, "BDO") == pytest.approx(2500)
    assert _bal(chat_env, "Cash") == pytest.approx(0)
    assert "Moved ₱500.00" in reply.response
    assert "Emptied Cash" in reply.response
    assert reply.mood == "happy"


def test_failed_clause_does_not_stop_later_clauses(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "transfer 5000 from Gcash to BDO then empty my cash wallet"},
    ])
    reply = _ask(chat_env, "transfer 5000 from Gcash to BDO then empty my cash wallet")
    assert "only has" in reply.response
    assert "Emptied Cash" in reply.response
    assert _bal(chat_env, "Gcash") == pytest.approx(1500)  # failed transfer changed nothing
    assert _bal(chat_env, "BDO") == pytest.approx(2000)
    assert _bal(chat_env, "Cash") == pytest.approx(0)      # later clause still ran
    assert reply.mood == "alert"


def test_pronoun_followup_uses_previous_wallet_without_llm(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "set Gcash to 100 then empty it"},
    ])
    monkeypatch.setattr(chat_env["wallet_llm"], "extract_wallet_action", chat_env["no_llm_wallet_action"])
    reply = _ask(chat_env, "set Gcash to 100 then empty it")
    assert _bal(chat_env, "Gcash") == pytest.approx(0)
    assert "Gcash" in reply.response


def test_unknown_wallet_does_not_touch_other_wallets(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "set Narnia to 500"},
    ])
    monkeypatch.setattr(chat_env["wallet_llm"], "extract_wallet_action", chat_env["no_llm_wallet_action"])
    reply = _ask(chat_env, "set Narnia to 500")
    assert "narnia" in reply.response.lower()
    assert "Gcash" in reply.response  # lists real wallet names
    for name in ("Gcash", "Cash", "BDO", "Gotyme"):
        assert _bal(chat_env, name) != 500 or name == "Gotyme"  # nothing was set to 500
    assert reply.mood == "oops"


def test_missing_amount_wallet_reply_is_curious(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "wallet_action", "raw_segment": "reset Gcash"},
    ])
    monkeypatch.setattr(chat_env["wallet_llm"], "extract_wallet_action", lambda *a, **k: {
        "is_wallet_action": True, "action": "set_balance", "wallet_hint": "Gcash",
        "to_wallet_hint": "", "new_name": "", "amount": 0, "amount_stated": False,
        "adjust_direction": "none", "wallet_type": "none",
    })
    reply = _ask(chat_env, "reset Gcash")
    assert "amount" in reply.response.lower()
    assert reply.mood == "curious"


def test_greedy_transfer_cannot_swallow_a_following_clause(chat_env, monkeypatch):
    # Parser-level guard: a transfer hint must not swallow "and empty cash".
    parsed = wallet_actions.parse_wallet_action("transfer 500 from Gcash to BDO and empty Cash", [])
    assert parsed is None or wallet_actions.clean_hint(parsed["to_wallet_hint"]).lower() == "bdo"


# --------------------------------------------------------------------------- #
# Mixed actions: logging + wallets in one message
# --------------------------------------------------------------------------- #
def _stub_log_tx(env, monkeypatch, item="coffee", amount=150, category="Food"):
    monkeypatch.setattr(env["nodes"], "extract_transaction", lambda message, history=None: {
        "item": item, "amount": amount, "category_hint": category,
        "transaction_type": "purchase", "currency": "PHP", "tx_date": None,
    })
    monkeypatch.setattr(env["nodes"], "resolve_category", lambda user_id, hint: category)
    monkeypatch.setattr(env["chat"].backend, "insert_transaction", lambda *a, **kw: 501)


def test_log_transaction_and_wallet_action_both_run(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "log_transaction", "raw_segment": "log coffee 150 gcash"},
        {"action_type": "wallet_action", "raw_segment": "empty my cash wallet"},
    ])
    _stub_log_tx(chat_env, monkeypatch)
    reply = _ask(chat_env, "log coffee 150 gcash and empty my cash wallet")
    assert _bal(chat_env, "Gcash") == pytest.approx(1350)  # coffee paid from Gcash
    assert _bal(chat_env, "Cash") == pytest.approx(0)
    assert "Logged: coffee" in reply.response
    assert "150.00" in reply.response
    assert "Emptied Cash" in reply.response


def test_choose_wallet_reply_includes_logged_transaction_summary(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "log_transaction", "raw_segment": "log breakfast 99"},
    ])
    _stub_log_tx(chat_env, monkeypatch, item="breakfast", amount=99, category="Food")
    reply = _ask(chat_env, "log breakfast 99")
    assert reply.awaiting_wallet is True
    assert reply.mood == "curious"
    assert reply.pending_wallet and reply.pending_wallet.get("item") == "breakfast"
    assert reply.pending_wallet.get("category") == "Food"

    picked = asyncio.run(chat_env["chat"].choose_wallet(
        chat_env["chat"].ChooseWalletRequest(wallet_id=5, pending_wallet=reply.pending_wallet),
        user_id="alice",
    ))
    assert "Logged: breakfast" in picked.response
    assert "₱99.00" in picked.response
    assert "(Food)" in picked.response
    assert "On Hand" in picked.response
    assert "201.00" in picked.response
    assert _bal(chat_env, "On Hand") == pytest.approx(201)
    assert picked.mood == "happy"


def test_logged_expense_moods(chat_env, monkeypatch):
    # Plain log → happy
    _script_decompose(chat_env, monkeypatch, [{"action_type": "log_transaction", "raw_segment": "log coffee 150 gcash"}])
    _stub_log_tx(chat_env, monkeypatch)
    plain = _ask(chat_env, "log coffee 150 gcash", client_request_id="m1")
    assert plain.mood == "happy"

    # Over budget → alert
    import db.models as db_models
    monkeypatch.setattr(db_models, "get_budget", lambda uid, cat, period="monthly": 100)
    monkeypatch.setattr(db_models, "get_month_spent", lambda uid, cat: 250)
    over = _ask(chat_env, "log coffee 150 gcash", client_request_id="m2")
    assert over.mood == "alert"


def test_advice_action_uses_snapshot_and_history(chat_env, monkeypatch):
    # "Should I buy X?" style questions must reach the advisor, not the logger,
    # with the live money snapshot and the conversation history attached.
    import importlib

    mod = importlib.import_module("app.services.advisor_context")
    monkeypatch.setattr(mod, "build_user_snapshot", lambda uid: "SNAPSHOT: Gcash ₱1,200; Food ₱500 left")
    _script_decompose(chat_env, monkeypatch, [
        {"action_type": "advice", "raw_segment": "should I buy an iPhone for 50k?"},
    ])
    captured = {}

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured.update(message=message, history=history or [], context=context, live_web=live_web)
        return "Pros: nice camera.\nCons: 50k hits your savings.\nVerdict: Wait."

    monkeypatch.setattr(chat_env["nodes"], "generate_fallback_reply", fake_reply)
    req = chat_env["chat"].ChatRequest(
        message="should I buy an iPhone for 50k?",
        history=[
            {"role": "user", "content": "my goal is 100k emergency fund"},
            {"role": "assistant", "content": "Noted."},
        ],
        client_request_id="adv-1",
    )
    reply = asyncio.run(chat_env["chat"].send_message(req, user_id="alice"))
    assert "Verdict: Wait." in reply.response
    assert reply.mood == "curious"
    assert captured["context"].startswith("SNAPSHOT:")
    assert any("emergency fund" in h["content"] for h in captured["history"])
    assert captured["message"] == "should I buy an iPhone for 50k?"


def test_advisor_snapshot_includes_profile_wallets_budgets_spending(chat_env, monkeypatch):
    import importlib

    import db.models as db_models

    mod = importlib.import_module("app.services.advisor_context")
    monkeypatch.setattr(mod, "_load_profile", lambda uid: {
        "display_name": "Vanz",
        "monthly_income": 18500,
        "paydays": [15, 30],
        "ef_current": 30000,
        "ef_target": 100000,
        "categories": [{"name": "Food", "kind": "need", "monthly_limit": 3000}],
        "commitments": [{"name": "Rent", "amount": 5000, "due_day": 1}],
        "checkins": ["2026-12-27"],
    })
    monkeypatch.setattr(db_models, "get_user_categories", lambda uid: ["Food"])
    monkeypatch.setattr(db_models, "get_budget", lambda uid, cat, period="monthly": 1000 if cat == "Food" else None)
    monkeypatch.setattr(db_models, "get_month_spent", lambda uid, cat: 850)
    # Postgres patch returns a dict wrapper; the snapshot must handle both shapes.
    monkeypatch.setattr(db_models, "query_transactions", lambda uid, **kw: {
        "transactions": [{"item": "coffee", "amount": 150, "category": "Food", "tx_timestamp": "2026-12-28 09:00:00"}],
        "total": 150,
        "count": 1,
    })
    monkeypatch.setattr(db_models, "get_recent_transactions", lambda uid, limit=8: [
        {"item": "coffee", "amount": 150, "category": "Food", "tx_timestamp": "2026-12-28 09:00:00"}
    ])
    snap = mod.build_user_snapshot("alice")
    assert "monthly take-home ₱18,500.00" in snap
    assert "EMERGENCY FUND: ₱30,000.00 saved of ₱100,000.00 target" in snap
    assert "Rent ₱5,000.00" in snap
    assert "Gcash (Bank) ₱1,500.00" in snap
    assert "Food ₱850.00 of ₱1,000.00 (₱150.00 left)" in snap
    assert "SPENT THIS MONTH SO FAR: ₱150.00" in snap
    assert "coffee ₱150.00 (Food)" in snap


def test_fallback_reply_is_curious_and_fatal_error_is_oops(chat_env, monkeypatch):
    _script_decompose(chat_env, monkeypatch, [{"action_type": "chat", "raw_segment": "hello"}])
    monkeypatch.setattr(chat_env["nodes"], "generate_fallback_reply", lambda *a, **k: "Hi. Try “coffee 150 gcash”.")
    hi = _ask(chat_env, "hello", client_request_id="f1")
    assert hi.mood == "curious"
    assert hi.trace and hi.trace["status"] == "done"
    assert any(s["label"] == "Wrote answer" for s in hi.trace["steps"])

    monkeypatch.delenv("OPENCODE_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    broken = _ask(chat_env, "coffee 150", client_request_id="f2")
    assert broken.mood == "oops"
    assert broken.trace and broken.trace["status"] == "error"


# --------------------------------------------------------------------------- #
# Clause splitter + parser edge cases
# --------------------------------------------------------------------------- #
def test_split_clauses_keeps_decimals_and_thousands_intact():
    assert wallet_actions.split_clauses("reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74") == [
        "reset Gcash to 0",
        "make the value 39.36 pesos",
        "set Gotyme to 1029.74",
    ]
    assert wallet_actions.split_clauses("set Gcash to 1,029.74 and set BDO to 2.5k") == [
        "set Gcash to 1,029.74",
        "set BDO to 2.5k",
    ]
    assert wallet_actions.split_clauses("transfer 500 from Gcash to BDO, empty Cash; add 100 to Gcash") == [
        "transfer 500 from Gcash to BDO",
        "empty Cash",
        "add 100 to Gcash",
    ]


def test_pronoun_and_context_parsing():
    p = wallet_actions.parse_wallet_action("empty it", [], focus="Gcash")
    assert p and p["action"] == "empty"
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"

    p = wallet_actions.parse_wallet_action("set it to 250", [], focus="Gcash")
    assert p and p["action"] == "set_balance" and p["amount"] == 250
    assert wallet_actions.clean_hint(p["wallet_hint"]).lower() == "gcash"

    # Without any wallet in focus, a pronoun is not guessed.
    assert wallet_actions.parse_wallet_action("empty it", [], focus="") is None

    # Multi-clause text is never parsed as one greedy action.
    assert wallet_actions.parse_wallet_action(
        "reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74", []
    ) is None
