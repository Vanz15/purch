"""Regression tests from the real thread: mixed query+advice, EF Q&A, capabilities."""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))


def _filters(**overrides):
    out = {
        "category": None,
        "category_hint": "",
        "categories": ["Food", "Transport"],
        "category_mode": "include",
        "is_unclear": False,
        "start_date": "2026-12-28",
        "end_date": "2026-12-31",
        "query_type": "list_transactions",
        "limit": None,
        "item_hint": None,
    }
    out.update(overrides)
    return out


def test_list_transactions_reply_includes_database_total_and_clean_label(monkeypatch):
    import agent.nodes as nodes
    import db.models as db_models
    import llm.query_extraction as qe

    rows = [
        {"item": "Bukid Needs", "amount": 100.0, "category": "Food & Groceries", "tx_timestamp": "2026-12-31 12:53"},
        {"item": "Load", "amount": 241.0, "category": "Family Support", "tx_timestamp": "2026-12-30 20:43"},
    ]
    monkeypatch.setattr(qe, "extract_query_filters", lambda message, categories=None, history=None: _filters())
    monkeypatch.setattr(db_models, "get_user_categories", lambda uid: ["Food", "Transport"])
    monkeypatch.setattr(
        db_models,
        "query_transactions",
        lambda *a, **k: {"transactions": rows, "total": 341.0, "count": 2},
    )
    state = {"user_id": "alice", "message": "check my recent spendings this week", "history": []}
    out = nodes.query_transactions_node(state)
    assert "Your transactions for all categories:" in out["response"]
    assert "Total: ₱341.00 across 2 transactions." in out["response"]
    assert "all categories transactions" not in out["response"]


def test_budget_remaining_without_category_lists_budget_summaries_instead_of_dead_end(monkeypatch):
    import agent.nodes as nodes
    import db.models as db_models
    import llm.query_extraction as qe

    monkeypatch.setattr(
        qe,
        "extract_query_filters",
        lambda message, categories=None, history=None: _filters(query_type="budget_remaining"),
    )
    monkeypatch.setattr(db_models, "get_user_categories", lambda uid: ["Food", "Transport"])
    monkeypatch.setattr(db_models, "get_budget", lambda uid, cat, period="monthly": 3000 if cat == "Food" else None)
    monkeypatch.setattr(db_models, "get_month_spent", lambda uid, cat: 1200 if cat == "Food" else 0)

    state = {"user_id": "alice", "message": "how much budget is left?", "history": []}
    out = nodes.query_transactions_node(state)
    assert "Food" in out["response"]
    assert "₱1,800.00" in out["response"]
    assert "only works per specific category" not in out["response"].lower()


def test_profile_card_includes_exact_emergency_fund_and_income(monkeypatch):
    from app.services import advisor_context

    monkeypatch.setattr(
        advisor_context,
        "_load_profile",
        lambda uid: {
            "display_name": "Vanz",
            "age": 23,
            "monthly_income": 18500,
            "ef_current": 30000,
            "ef_target": 100000,
        },
    )
    card = advisor_context.profile_card("alice")
    assert "emergency fund: ₱30,000.00 saved of ₱100,000.00 target" in card
    assert "monthly take-home ₱18,500.00" in card
    assert "still building" not in card


def test_graph_passes_prior_action_results_to_next_action(monkeypatch):
    import agent.graph as graph
    import db.models as db_models

    monkeypatch.setattr(
        graph,
        "plan_turn",
        lambda uid, message, history=None: (
            {"language": "english", "needs_personal_data": False, "search_queries": [], "fallback": False},
            [
                {"action_type": "query_transactions", "raw_segment": "check my recent spendings this week"},
                {"action_type": "advice", "raw_segment": "what are your thoughts on my spending profile?"},
            ],
        ),
    )
    seen = {}

    def fake_query(state):
        return {"response": "Total: ₱2,461.00 across 9 transactions.", "mood": "idle"}

    def fake_advice(state):
        seen["prior"] = state.get("prior_results")
        return {"response": "advice ok", "mood": "curious"}

    monkeypatch.setitem(graph.ACTION_HANDLERS, "query_transactions", fake_query)
    monkeypatch.setitem(graph.ACTION_HANDLERS, "advice", fake_advice)
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)

    out = graph.run_agent("alice", "check my recent spendings this week. then thoughts?", [])
    assert out["response"].endswith("advice ok")
    assert any(r.get("action_type") == "query_transactions" and "2,461.00" in r.get("response", "") for r in seen["prior"])


def test_fallback_node_injects_prior_results_and_loads_snapshot_for_advice(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner
    from app.services import advisor_context

    captured = {}

    def fake_tools(uid, plan):
        captured["plan"] = plan
        return {"context": "EMERGENCY FUND: ₱30,000.00 saved of ₱100,000.00 target", "web_text": "", "sources": [], "tools_used": []}

    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("plan attached; planner must not run")),
    )
    monkeypatch.setattr("agent.tools.run_plan_tools", fake_tools)
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(
        nodes,
        "generate_fallback_reply",
        lambda message, tone, history=None, context="", live_web="": captured.update(context=context, live_web=live_web) or "ok",
    )
    state = {
        "user_id": "alice",
        "message": "what are your thoughts on my spending profile?",
        "history": [],
        "plan": {"language": "english", "needs_personal_data": False, "search_queries": [], "fallback": False},
        "prior_results": [
            {"action_type": "query_transactions", "response": "Total: ₱2,461.00 across 9 transactions."}
        ],
    }
    nodes.fallback_reply_node(state)
    assert captured["plan"]["needs_personal_data"] is True
    assert "Total: ₱2,461.00 across 9 transactions." in captured["context"]
    assert "EMERGENCY FUND: ₱30,000.00" in captured["context"]


def test_router_and_graph_know_general_profile_query_action():
    import agent.graph as graph
    import agent.router as router

    assert "profile_query" in router.ACTION_TYPES
    assert "profile_query" in graph.ACTION_HANDLERS
    assert "profile_query" in router.SYSTEM_PROMPT
    assert "what's my EF" in router.SYSTEM_PROMPT or "emergency fund" in router.SYSTEM_PROMPT.lower()


def test_advisor_prompt_states_capabilities_and_no_fake_ef_edits(monkeypatch):
    import llm.tone as tone

    captured = {}

    class _Completions:
        def create(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="Done."))])

    fake = SimpleNamespace(chat=SimpleNamespace(completions=_Completions()))
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    tone.generate_fallback_reply("how can i change my emergency fund?", "neutral", [])
    system = captured["messages"][0]["content"]
    assert "APP CAPABILITIES" in system
    assert "Chat CANNOT edit emergency fund" in system
    assert "Plan" in system
