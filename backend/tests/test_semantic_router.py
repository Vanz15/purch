"""One semantic router call: actions + reply plan + clarification."""
import json
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

TRIM_MESSAGE = (
    "can you set this:\n\n"
    "Trim to speed up EF gap ₱70,000:\n"
    "- Dining Out ₱1,200 → ₱800 (save ₱400)\n"
    "- Shopping ₱1,000 → ₱500 (save ₱500)\n"
    "- Subscriptions ₱400 → keep, or cut if unused\n"
    "- Other ₱1,500 → ₱1,000 (save ₱500)"
)
CREDIT_HISTORY = [
    {"role": "user", "content": "should i activate credit card so i can buy needs in installments?"},
    {"role": "assistant", "content": "Not yet — installment is not lighter. It spreads the same cost."},
]


class _FakeCompletions:
    def __init__(self, args):
        self.args = args
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        tool_calls=[
                            SimpleNamespace(
                                function=SimpleNamespace(
                                    name="route_message",
                                    arguments=json.dumps(self.args),
                                )
                            )
                        ]
                    )
                )
            ]
        )


def _fake_client(args):
    completions = _FakeCompletions(args)
    return SimpleNamespace(chat=SimpleNamespace(completions=completions)), completions


def test_router_one_call_returns_budget_actions_and_plan(monkeypatch):
    from agent import router

    args = {
        "language": "english",
        "actions": [
            {
                "action_type": "set_budget",
                "raw_segment": "Dining Out ₱1,200 → ₱800 (save ₱400)",
                "category": "Dining Out",
                "amount": 800,
            },
            {
                "action_type": "set_budget",
                "raw_segment": "Shopping ₱1,000 → ₱500 (save ₱500)",
                "category": "Shopping",
                "amount": 500,
            },
            {
                "action_type": "set_budget",
                "raw_segment": "Other ₱1,500 → ₱1,000 (save ₱500)",
                "category": "Other",
                "amount": 1000,
            },
        ],
        "needs_personal_data": False,
        "search_queries": ["  credit card installment  ", "", "third ignored", 123],
        "needs_clarification": False,
        "clarification_question": "",
    }
    fake, completions = _fake_client(args)
    monkeypatch.setattr(router, "get_client", lambda: fake)

    route = router.route_message(TRIM_MESSAGE, CREDIT_HISTORY)

    assert route["language"] == "english"
    assert route["needs_personal_data"] is False
    assert route["search_queries"] == ["credit card installment", "third ignored"]
    assert route["needs_clarification"] is False
    assert route["fallback"] is False
    assert route["actions"] == [
        {
            "action_type": "set_budget",
            "raw_segment": "Dining Out ₱1,200 → ₱800 (save ₱400)",
            "category": "Dining Out",
            "amount": 800.0,
        },
        {
            "action_type": "set_budget",
            "raw_segment": "Shopping ₱1,000 → ₱500 (save ₱500)",
            "category": "Shopping",
            "amount": 500.0,
        },
        {
            "action_type": "set_budget",
            "raw_segment": "Other ₱1,500 → ₱1,000 (save ₱500)",
            "category": "Other",
            "amount": 1000.0,
        },
    ]
    assert len(completions.calls) == 1
    call = completions.calls[0]
    assert call["tools"] == [router.ROUTE_TOOL]
    assert call["tool_choice"] == {"type": "function", "function": {"name": "route_message"}}
    assert call["timeout"] >= 20.0
    user = call["messages"][1]["content"]
    assert "background context only" in user
    assert user.rstrip().endswith(TRIM_MESSAGE)
    assert "Language follows the CURRENT MESSAGE" in router.SYSTEM_PROMPT


def _budget_route():
    return {
        "language": "english",
        "actions": [
            {
                "action_type": "set_budget",
                "raw_segment": "Dining Out ₱1,200 → ₱800 (save ₱400)",
                "category": "Dining Out",
                "amount": 800.0,
            },
            {
                "action_type": "set_budget",
                "raw_segment": "Shopping ₱1,000 → ₱500 (save ₱500)",
                "category": "Shopping",
                "amount": 500.0,
            },
            {
                "action_type": "set_budget",
                "raw_segment": "Other ₱1,500 → ₱1,000 (save ₱500)",
                "category": "Other",
                "amount": 1000.0,
            },
        ],
        "needs_personal_data": False,
        "search_queries": [],
        "needs_clarification": False,
        "clarification_question": "",
        "fallback": False,
    }


def test_run_agent_uses_router_once_and_executes_budget_params(monkeypatch):
    import agent.graph as graph
    import agent.nodes as nodes
    import db.models as db_models

    route_calls = []
    set_calls = []

    def fake_route(message, history=None):
        route_calls.append((message, history))
        return _budget_route()

    monkeypatch.setattr(graph, "route_message", fake_route)
    monkeypatch.setattr(
        graph,
        "fast_actions",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("keyword fast path must not decide when router works")),
    )
    monkeypatch.setattr(
        graph,
        "decompose_message",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("old decompose must not run when router works")),
    )
    monkeypatch.setattr(nodes, "resolve_category", lambda uid, hint: hint)
    monkeypatch.setattr(
        db_models,
        "set_budget",
        lambda uid, cat, amount, period="monthly": set_calls.append((cat, float(amount))),
    )
    monkeypatch.setattr(nodes, "_sync_profile_category_limit", lambda *a, **k: None)
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)

    out = graph.run_agent("alice", TRIM_MESSAGE, CREDIT_HISTORY)

    assert len(route_calls) == 1
    assert set_calls == [("Dining Out", 800.0), ("Shopping", 500.0), ("Other", 1000.0)]
    assert out["budget_action"] == "set"
    assert "Dining Out" in out["response"]
    assert "Shopping" in out["response"]
    assert "Other" in out["response"]


def test_run_agent_returns_clarification_without_running_handlers(monkeypatch):
    import agent.graph as graph
    import agent.nodes as nodes
    import db.models as db_models

    monkeypatch.setattr(
        graph,
        "route_message",
        lambda message, history=None: {
            "language": "english",
            "actions": [],
            "needs_personal_data": False,
            "search_queries": [],
            "needs_clarification": True,
            "clarification_question": "Which budget category should I delete?",
            "fallback": False,
        },
    )
    monkeypatch.setattr(
        nodes,
        "budget_action_node",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not execute ambiguous action")),
    )
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)

    out = graph.run_agent("alice", "delete that budget", [])
    assert out["response"] == "Which budget category should I delete?"
    assert out["mood"] == "curious"


def test_run_agent_falls_back_to_legacy_when_router_call_fails(monkeypatch):
    import agent.graph as graph
    import db.models as db_models

    seen = {}

    def fake_chat(state):
        seen["message"] = state["message"]
        seen["plan"] = state.get("plan")
        return {"response": "legacy ok", "mood": "curious"}

    monkeypatch.setattr(graph, "route_message", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("llm down")))
    monkeypatch.setattr(graph, "fast_actions", lambda uid, message: [{"action_type": "chat", "raw_segment": "hi"}])
    monkeypatch.setattr(
        graph,
        "decompose_message",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("fast path fallback should handle hi")),
    )
    monkeypatch.setitem(graph.ACTION_HANDLERS, "chat", fake_chat)
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)

    out = graph.run_agent("alice", "hi", [])
    assert out["response"] == "legacy ok"
    assert seen == {"message": "hi", "plan": None}


def test_fallback_node_uses_router_plan_without_second_planner_call(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {}

    def fake_search(query):
        captured["query"] = query
        return {
            "text": "PHILIPPINES MACRO (World Bank, latest available): inflation 2025: 1.66%",
            "sources": [{"title": "World Bank", "url": "https://data.worldbank.org/"}],
        }

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("router plan must replace second planner call")),
    )
    monkeypatch.setattr("app.services.web_lookup.search_web_bundle", fake_search)
    monkeypatch.setattr(
        nodes,
        "generate_fallback_reply",
        lambda message, tone, history=None, context="", live_web="": captured.update(
            live_web=live_web, context=context
        ) or "ok",
    )
    plan = {
        "language": "filipino",
        "needs_personal_data": False,
        "search_queries": ["Philippines inflation rate today"],
        "fallback": False,
    }
    nodes.fallback_reply_node({
        "user_id": "alice",
        "message": "Magkano ang inflation ngayon sa Pilipinas?",
        "history": [],
        "plan": plan,
    })
    assert captured["query"] == "Philippines inflation rate today"
    assert "PHILIPPINES MACRO" in captured["live_web"]
    assert "REPLY LANGUAGE: filipino" in captured["context"]
