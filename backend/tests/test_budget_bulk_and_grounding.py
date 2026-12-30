"""Multi-budget trim edits + current-message grounding regression tests."""
import json
import os
import sys
from types import SimpleNamespace

from sqlalchemy import create_engine, text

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


def test_bulk_budget_parser_reads_exact_trim_message():
    from agent.fast_path import fast_actions

    actions = fast_actions("alice", TRIM_MESSAGE)
    assert actions == [
        {"action_type": "set_budget", "raw_segment": "set Dining Out budget to 800"},
        {"action_type": "set_budget", "raw_segment": "set Shopping budget to 500"},
        {"action_type": "set_budget", "raw_segment": "set Other budget to 1000"},
    ]


def test_deterministic_budget_set_skips_llm_and_syncs_profile(monkeypatch):
    import agent.nodes as nodes
    import db.models as db_models
    import llm.budget_extraction as be

    parsed = be.parse_budget_set("set Dining Out budget to 800")
    assert parsed == {"category_hint": "Dining Out", "action": "set", "limit_amount": 800.0}
    assert be.parse_budget_set("maybe set Dining Out budget to a lot") is None

    monkeypatch.setattr(
        be,
        "extract_budget_action",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("LLM should not run for set X budget to N")),
    )
    calls = {}
    monkeypatch.setattr(nodes, "resolve_category", lambda uid, hint: hint)
    monkeypatch.setattr(
        db_models,
        "set_budget",
        lambda uid, cat, amount, period="monthly": calls.setdefault("budget", []).append((uid, cat, amount)),
    )
    monkeypatch.setattr(
        nodes,
        "_sync_profile_category_limit",
        lambda uid, cat, amount: calls.setdefault("profile", []).append((uid, cat, amount)),
    )
    state = {
        "user_id": "alice",
        "message": "set Dining Out budget to 800",
        "history": CREDIT_HISTORY,
    }
    out = nodes.budget_action_node(state)
    assert out["mood"] == "happy"
    assert out["budget_action"] == "set"
    assert out["category"] == "Dining Out"
    assert "Dining Out" in out["response"] and "800.00" in out["response"]
    assert calls["budget"] == [("alice", "Dining Out", 800.0)]
    assert calls["profile"] == [("alice", "Dining Out", 800.0)]


def test_profile_category_limit_sync_updates_only_matching_category(monkeypatch):
    import agent.nodes as nodes
    from app.services import db_backend

    engine = create_engine("sqlite:///:memory:", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE user_profiles (user_id TEXT PRIMARY KEY, data TEXT, updated_at TIMESTAMP)"
        ))
        conn.execute(
            text("INSERT INTO user_profiles (user_id, data) VALUES (:uid, :data)"),
            {
                "uid": "alice",
                "data": json.dumps({
                    "categories": [
                        {"name": "Dining Out", "kind": "want", "monthly_limit": 1200},
                        {"name": "Shopping", "kind": "want", "monthly_limit": 1000},
                    ]
                }),
            },
        )
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)
    nodes._sync_profile_category_limit("alice", "dining out", 800.0)
    nodes._sync_profile_category_limit("alice", "Shopping", 0.0)
    with engine.connect() as conn:
        data = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    limits = {c["name"]: c["monthly_limit"] for c in data["categories"]}
    assert limits == {"Dining Out": 800.0, "Shopping": 0.0}


def test_run_agent_executes_all_trim_budget_actions_without_repeating_credit_advice(monkeypatch):
    import agent.graph as graph
    import agent.nodes as nodes
    import db.models as db_models

    set_calls = []
    profile_calls = []
    monkeypatch.setattr(nodes, "resolve_category", lambda uid, hint: hint)
    monkeypatch.setattr(
        db_models,
        "set_budget",
        lambda uid, cat, amount, period="monthly": set_calls.append((cat, float(amount))),
    )
    monkeypatch.setattr(
        nodes,
        "_sync_profile_category_limit",
        lambda uid, cat, amount: profile_calls.append((cat, float(amount))),
    )
    monkeypatch.setattr(db_models, "log_interaction", lambda **kwargs: None)

    out = graph.run_agent("alice", TRIM_MESSAGE, CREDIT_HISTORY)
    assert set_calls == [("Dining Out", 800.0), ("Shopping", 500.0), ("Other", 1000.0)]
    assert profile_calls == set_calls
    assert out["budget_action"] == "set"
    assert "Dining Out" in out["response"]
    assert "Shopping" in out["response"]
    assert "Other" in out["response"]
    assert "credit card" not in out["response"].lower()
    assert "installment" not in out["response"].lower()


def test_prompts_ground_on_current_message_not_prior_topic(monkeypatch):
    import agent.planner as planner
    import llm.tone as tone
    from llm.context import user_content

    context = user_content(TRIM_MESSAGE, CREDIT_HISTORY)
    assert "background context only" in context
    assert "Current message (answer or act ONLY on this now" in context
    assert context.rstrip().endswith(TRIM_MESSAGE)
    assert context.index("credit card") < context.index(TRIM_MESSAGE)

    assert "Focus ONLY on the CURRENT MESSAGE" in planner.SYSTEM_PROMPT
    assert "never copy its search queries" in planner.SYSTEM_PROMPT

    captured = {}

    class _Completions:
        def create(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content="Done."))]
            )

    fake = SimpleNamespace(chat=SimpleNamespace(completions=_Completions()))
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    tone.generate_fallback_reply(TRIM_MESSAGE, "neutral", CREDIT_HISTORY)
    system = captured["messages"][0]["content"]
    user = captured["messages"][1]["content"]
    assert "Answer ONLY the CURRENT MESSAGE" in system
    assert "never re-answer or repeat a previous answer" in system
    assert "background context only" in user
    assert user.rstrip().endswith(TRIM_MESSAGE)
