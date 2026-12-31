"""Fast-path router + latency wins (skips the extra decompose LLM call)."""
import asyncio
import os
import sys

import pytest
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from agent.fast_path import fast_actions  # noqa: E402
from app.services import wallet_backend  # noqa: E402


@pytest.fixture
def wallets(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'fp.db'}", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE wallets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, "
            "name TEXT, wallet_type TEXT, balance REAL DEFAULT 0, starting_balance REAL DEFAULT 0, "
            "note TEXT, color TEXT, is_archived BOOLEAN DEFAULT 0, created_at TIMESTAMP, updated_at TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE wallet_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER, "
            "user_id TEXT, transaction_id INTEGER, amount_delta REAL, entry_type TEXT, description TEXT, "
            "created_at TIMESTAMP)"
        ))
        conn.execute(text(
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance, is_archived, color) VALUES "
            "(1, 'alice', 'Gcash', 'Bank', 1500, 0, ''), (2, 'alice', 'Cash', 'Cash', 500, 0, '')"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    monkeypatch.setattr(wallet_backend, "_available_cache", True)
    yield engine
    monkeypatch.setattr(wallet_backend, "_available_cache", None)


def _kind(msg, uid="alice"):
    actions = fast_actions(uid, msg)
    return actions[0]["action_type"] if actions else None


def test_greetings_and_advice_route_without_decompose():
    assert _kind("hi") == "chat"
    assert _kind("Hello there!") == "chat"
    assert _kind("thanks po") == "chat"
    assert _kind("should I buy a polo shirt") == "advice"
    assert _kind("should i buy an iPhone for 50k?") == "advice"
    assert _kind("can I afford a 2k concert ticket?") == "advice"
    assert _kind("is it worth it") == "advice"
    assert _kind("how do I save more each month?") == "advice"


def test_simple_purchases_route_to_log():
    assert _kind("coffee 150 gcash") == "log_transaction"
    assert _kind("milk tea 85 gcash") == "log_transaction"
    assert _kind("fries 100 php") == "log_transaction"
    assert _kind("log breakfast 99") == "log_transaction"
    assert _kind("grab ride 240 cash") == "log_transaction"
    # ambiguous / multi / question → let the LLM decomposer handle it
    assert _kind("coffee 150 and fries 100") is None
    assert _kind("coffee 150 gcash then set food budget to 3000") is None
    assert _kind("is coffee 150 worth it?") == "advice"
    assert _kind("how much did I spend on coffee") == "query_transactions"
    assert _kind("how much is left in my food budget?") == "query_transactions"
    assert _kind("set food budget to 3000") == "set_budget"
    assert _kind("remove my food budget") == "zero_budget"
    assert _kind("delete my food budget") == "delete_budget"


def test_general_money_questions_route_to_advisor(wallets):
    # Questions are not spending queries and must reach the advisor directly.
    assert _kind("what is inflation?") == "advice"
    assert _kind("why is my budget short this month?") == "advice"
    assert _kind("how much is an iPhone 17?") == "advice"
    assert _kind("what are SSS contribution rates in 2026?") == "advice"
    assert _kind("is crypto risky for me?") == "advice"
    assert _kind("explain emergency funds") == "advice"
    # Polite action requests still execute rather than turning into advice.
    assert _kind("can you transfer 500 from Gcash to Cash?") == "wallet_action"


def test_wallet_commands_skip_llm_entirely(wallets):
    assert _kind("set Gcash to 500") == "wallet_action"
    assert _kind("empty my Gcash wallet") == "wallet_action"
    assert _kind("transfer 500 from Gcash to Cash") == "wallet_action"
    # "send 500 to Maria" is a payment/log, never a transfer — leave to decompose
    assert _kind("send 500 to Maria") is None


def test_explainer_with_investment_question_stays_single_advice():
    q = (
        "Explain how bitcoin works and would you recommend it to my finances "
        "investing to it given that it is low and projected to rise in 4 years?"
    )
    assert fast_actions("alice", q) == [{"action_type": "advice", "raw_segment": q}]


def test_personal_narration_is_chat_not_a_transaction():
    assert _kind("I am 23 years old") == "chat"
    assert _kind("I'm 23 years old") == "chat"
    assert _kind("I feel stressed about money today") == "chat"
    assert _kind("My age is 23") == "chat"
    # real purchases still parse
    assert _kind("coffee 150 gcash") == "log_transaction"


def test_question_with_and_but_real_command_still_decomposes(wallets):
    # A real command mixed into a question must still go through decompose.
    assert fast_actions("alice", "what did I spend and log coffee 150 gcash") is None


def test_graph_skips_decompose_llm_on_fast_path(wallets, monkeypatch):
    import agent.graph as graph
    import agent.nodes as nodes
    import agent.router as router
    import llm.decompose as decompose

    monkeypatch.setattr(router, "route_message", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("llm down")))
    monkeypatch.setattr(decompose, "decompose_message", lambda *a, **k: (_ for _ in ()).throw(AssertionError("decompose LLM should be skipped")))
    monkeypatch.setattr(nodes, "extract_transaction", lambda message, history=None: {
        "item": "coffee", "amount": 150, "category_hint": "Food",
        "transaction_type": "purchase", "currency": "PHP", "tx_date": None,
    })
    monkeypatch.setattr(nodes, "resolve_category", lambda uid, hint: "Food")
    from app.services import bootstrap as backend

    monkeypatch.setattr(backend, "insert_transaction", lambda *a, **kw: 77)
    import db.models as db_models

    monkeypatch.setattr(db_models, "log_interaction", lambda **k: None)
    monkeypatch.setattr(db_models, "get_budget", lambda *a, **k: None)
    out = graph.run_agent("alice", "coffee 150 gcash", [])
    assert "Logged: coffee" in out["response"]
    assert "150.00" in out["response"]
    # terse confirmation only: no extra tone-comment LLM call needed
    assert out["mood"] == "happy"
