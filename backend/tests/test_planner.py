"""Model-driven planner: language, personal-data need, and search queries (no keyword gate)."""
import json
from types import SimpleNamespace

import pytest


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
                                    name="plan_response",
                                    arguments=json.dumps(self.args),
                                )
                            )
                        ],
                        content=None,
                    )
                )
            ]
        )


class _FakeClient:
    def __init__(self, args):
        self.completions = _FakeCompletions(args)
        self.chat = SimpleNamespace(completions=self.completions)


def test_planner_understands_tagalog_inflation_query_without_keywords(monkeypatch):
    import agent.planner as planner
    import agent.router as router

    fake = _FakeClient({
        "language": "filipino",
        "needs_personal_data": False,
        "search_queries": ["Philippines inflation rate today"],
    })
    monkeypatch.setattr(router, "get_client", lambda: fake)
    plan = planner.plan_turn("Magkano ang inflation ngayon sa Pilipinas?")
    assert plan["language"] == "filipino"
    assert plan["needs_personal_data"] is False
    assert plan["search_queries"] == ["Philippines inflation rate today"]
    assert plan["fallback"] is False
    call = fake.completions.calls[0]
    assert call["tools"] == [router.ROUTE_TOOL]
    assert call["tool_choice"]["function"]["name"] == "route_message"


def test_planner_taglish_advice_needs_personal_data_and_live_search(monkeypatch):
    import agent.planner as planner
    import agent.router as router

    fake = _FakeClient({
        "language": "taglish",
        "needs_personal_data": True,
        "search_queries": ["bitcoin price today", "bitcoin market outlook"],
    })
    monkeypatch.setattr(router, "get_client", lambda: fake)
    plan = planner.plan_turn("Ok ba mag-invest sa bitcoin ngayon?")
    assert plan["language"] == "taglish"
    assert plan["needs_personal_data"] is True
    assert plan["search_queries"] == ["bitcoin price today", "bitcoin market outlook"]


def test_planner_coerces_limits_and_filters_bad_values(monkeypatch):
    import agent.planner as planner
    import agent.router as router

    fake = _FakeClient({
        "language": "klingon",
        "needs_personal_data": "yes",
        "search_queries": ["  bitcoin   price  ", "", "inflation PH", "third query", 123],
    })
    monkeypatch.setattr(router, "get_client", lambda: fake)
    plan = planner.plan_turn("anything")
    assert plan["language"] == "english"
    assert plan["needs_personal_data"] is True
    assert plan["search_queries"] == ["bitcoin price", "inflation PH"]


def test_planner_scrubs_email_and_phone_from_search_queries(monkeypatch):
    import agent.planner as planner
    import agent.router as router

    fake = _FakeClient({
        "language": "english",
        "needs_personal_data": False,
        "search_queries": ["contact me at aivann@example.com or +63 917 123 4567 bitcoin price"],
    })
    monkeypatch.setattr(router, "get_client", lambda: fake)
    plan = planner.plan_turn("bitcoin price")
    assert plan["search_queries"] == ["contact me at or bitcoin price"]


def test_planner_rejects_missing_tool_call(monkeypatch):
    import agent.planner as planner
    import agent.router as router

    class _NoToolClient:
        def __init__(self):
            self.chat = SimpleNamespace(
                completions=SimpleNamespace(
                    create=lambda **k: SimpleNamespace(
                        choices=[SimpleNamespace(message=SimpleNamespace(tool_calls=[], content="{}"))]
                    )
                )
            )

    monkeypatch.setattr(router, "get_client", lambda: _NoToolClient())
    with pytest.raises(RuntimeError):
        planner.plan_turn("hello")


def test_plan_or_fallback_uses_existing_keyword_lookup_only_on_planner_error(monkeypatch):
    import agent.planner as planner
    from app.services import web_lookup

    monkeypatch.setattr(planner, "plan_turn", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("llm down")))
    monkeypatch.setattr(web_lookup, "resolve_query", lambda message, history=None: "bitcoin price today")
    plan = planner.plan_or_fallback("how much is bitcoin?", [])
    assert plan["fallback"] is True
    assert plan["needs_personal_data"] is True
    assert plan["search_queries"] == ["bitcoin price today"]

    # Planner success must not consult keyword lookup.
    monkeypatch.setattr(web_lookup, "resolve_query", lambda *a, **k: (_ for _ in ()).throw(AssertionError("keyword gate used")))
    monkeypatch.setattr(
        planner,
        "plan_turn",
        lambda *a, **k: {"language": "filipino", "needs_personal_data": False, "search_queries": ["inflation PH"], "fallback": False},
    )
    plan2 = planner.plan_or_fallback("Magkano ang inflation?", [])
    assert plan2["fallback"] is False
    assert plan2["search_queries"] == ["inflation PH"]
