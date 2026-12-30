"""Spending query replies follow the current message language from the router plan."""
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

ENGLISH_HISTORY = [
    {"role": "user", "content": "should i activate credit card?"},
    {"role": "assistant", "content": "Not yet."},
]


def _filters(**overrides):
    out = {
        "category": "Food",
        "category_hint": "Food",
        "categories": ["Food"],
        "category_mode": "include",
        "is_unclear": False,
        "start_date": None,
        "end_date": None,
        "query_type": "budget_remaining",
        "limit": None,
        "item_hint": None,
    }
    out.update(overrides)
    return out


def _setup_query(monkeypatch, filters, result=None):
    import agent.nodes as nodes
    import db.models as db_models
    import llm.query_extraction as qe

    monkeypatch.setattr(qe, "extract_query_filters", lambda message, categories=None, history=None: filters)
    monkeypatch.setattr(db_models, "get_user_categories", lambda uid: ["Food"])
    monkeypatch.setattr(db_models, "get_budget", lambda uid, cat, period="monthly": 3000)
    monkeypatch.setattr(db_models, "get_month_spent", lambda uid, cat: 1200)
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(
        db_models,
        "query_transactions",
        lambda *a, **kw: result or {"transactions": [], "total": 0, "count": 0},
    )
    return nodes


def test_budget_remaining_replies_filipino_for_tagalog_query_in_english_thread(monkeypatch):
    nodes = _setup_query(monkeypatch, _filters())
    state = {
        "user_id": "alice",
        "message": "Magkano na ang natitira sa food budget ko?",
        "history": ENGLISH_HISTORY,
        "plan": {"language": "filipino", "needs_personal_data": True, "search_queries": []},
    }
    out = nodes.query_transactions_node(state)
    assert "natitira" in out["response"].lower()
    assert "₱1800.00" in out["response"]
    assert "left in your" not in out["response"].lower()


def test_total_spent_replies_taglish_for_taglish_query_in_english_thread(monkeypatch):
    nodes = _setup_query(
        monkeypatch,
        _filters(query_type="total_spent", start_date="2026-12-28", end_date="2026-12-30"),
        result={"transactions": [{"item": "coffee"}], "total": 1200.0, "count": 5},
    )
    state = {
        "user_id": "alice",
        "message": "Magkano nagastos ko sa food this week?",
        "history": ENGLISH_HISTORY,
        "plan": {"language": "taglish", "needs_personal_data": True, "search_queries": []},
    }
    out = nodes.query_transactions_node(state)
    assert "nagastos" in out["response"].lower()
    assert "₱1200.00" in out["response"]
    assert "you spent" not in out["response"].lower()


def test_budget_remaining_stays_english_when_router_language_is_english(monkeypatch):
    nodes = _setup_query(monkeypatch, _filters())
    state = {
        "user_id": "alice",
        "message": "how much is left in my food budget?",
        "history": [],
        "plan": {"language": "english", "needs_personal_data": True, "search_queries": []},
    }
    out = nodes.query_transactions_node(state)
    assert "left in your Food budget" in out["response"]
