"""Golden eval harness for the planner -> tools -> advisor pipeline.

Cases live in tests/evals/assistant_cases.json: message, expected plan, fake
tool outputs, and assertions on tool use, privacy, sources, language, and
honesty. Runs deterministic (planner mocked to each case's expected plan).
"""
import json
import os
import pathlib
import sys

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import advisor_context, web_lookup  # noqa: E402

CASES = json.loads(
    (pathlib.Path(__file__).parent / "evals" / "assistant_cases.json").read_text(encoding="utf-8")
)


def test_keyword_fallback_is_observable_in_trace_and_logs(monkeypatch, caplog):
    import agent.nodes as nodes
    import agent.planner as planner
    import agent.tools as tools
    from app.services import activity

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda *a, **k: {
            "language": "english",
            "needs_personal_data": True,
            "search_queries": [],
            "fallback": True,
        },
    )
    monkeypatch.setattr(
        tools,
        "run_plan_tools",
        lambda uid, plan: {
            "context": "SNAP",
            "web_text": "",
            "sources": [],
            "tools_used": ["personal_snapshot"],
        },
    )
    monkeypatch.setattr(
        nodes,
        "generate_fallback_reply",
        lambda message, tone, history=None, context="", live_web="": "ok",
    )
    rec = activity.new_recorder()
    token = activity.set_current(rec)
    try:
        with caplog.at_level("INFO", logger="purch.agent"):
            nodes.fallback_reply_node({"user_id": "alice", "message": "hi", "history": []})
        trace = rec.snapshot()
    finally:
        activity.reset_current(token)
    plan_step = next(s for s in trace["steps"] if s["id"] == "plan")
    assert "keyword fallback" in plan_step["detail"]
    messages = " | ".join(r.getMessage() for r in caplog.records)
    assert "assistant plan: language=english" in messages
    assert "personal=True" in messages
    assert "fallback=True" in messages


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_assistant_eval_case(case, monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {"searches": [], "snapshot_calls": 0}
    plan = dict(case["plan"])
    plan.setdefault("fallback", False)
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(planner, "plan_or_fallback", lambda message, history=None: plan)

    def fake_snapshot(uid):
        captured["snapshot_calls"] += 1
        return "CURRENT SNAPSHOT: wallets ₱5,392.47"

    def fake_search(query):
        captured["searches"].append(query)
        if query not in case["search"]:
            raise AssertionError(f"unexpected search query: {query}")
        return case["search"][query]

    monkeypatch.setattr(advisor_context, "build_user_snapshot", fake_snapshot)
    monkeypatch.setattr(web_lookup, "search_web_bundle", fake_search)

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["context"] = context
        captured["live_web"] = live_web
        return f"answer for {case['name']}"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    from app.services import activity

    rec = activity.new_recorder()
    token = activity.set_current(rec)
    try:
        state = nodes.fallback_reply_node(
            {"user_id": "alice", "message": case["message"], "history": []}
        )
        trace = rec.snapshot()
    finally:
        activity.reset_current(token)
    exp = case["expect"]
    assert captured["snapshot_calls"] == exp["snapshot_calls"], "privacy: personal snapshot load count"
    assert captured["searches"] == exp["searches"], "tool search queries"
    for needle in exp["live_contains"]:
        assert needle in captured["live_web"], f"live_web missing {needle!r}"
    if not exp["live_contains"]:
        assert captured["live_web"] == ""
    for needle in exp["context_contains"]:
        assert needle in captured["context"], f"context missing {needle!r}"
    if "could not check online" not in exp["context_contains"]:
        assert "WEB LOOKUP" not in captured["context"]
    sources = [s["url"] for s in trace["sources"]]
    assert sources == exp["sources"]
    assert state["response"].startswith("answer for ")
