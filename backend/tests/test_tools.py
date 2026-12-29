"""Server-side assistant tools: finance search + personal snapshot, privacy by plan."""
from app.services import advisor_context, web_lookup


def test_run_plan_tools_finance_search_returns_text_and_sources(monkeypatch):
    import agent.tools as tools

    monkeypatch.setattr(
        advisor_context,
        "build_user_snapshot",
        lambda uid: (_ for _ in ()).throw(AssertionError("personal snapshot must not load")),
    )
    monkeypatch.setattr(
        web_lookup,
        "search_web_bundle",
        lambda q: {
            "text": f"RESULTS for {q}",
            "sources": [{"title": "CoinPaprika", "url": "https://coinpaprika.com/"}],
        },
    )
    out = tools.run_plan_tools(
        "alice",
        {"language": "taglish", "needs_personal_data": False, "search_queries": ["bitcoin price today"]},
    )
    assert out["web_text"] == "RESULTS for bitcoin price today"
    assert out["context"] == ""
    assert out["sources"] == [{"title": "CoinPaprika", "url": "https://coinpaprika.com/"}]
    assert out["tools_used"] == ["finance_search"]


def test_run_plan_tools_without_personal_data_includes_profile_card_only(monkeypatch):
    import agent.tools as tools

    monkeypatch.setattr(
        advisor_context,
        "build_user_snapshot",
        lambda uid: (_ for _ in ()).throw(AssertionError("full snapshot must not load")),
    )
    monkeypatch.setattr(advisor_context, "profile_card", lambda uid: "USER PROFILE: name Aivan; age 23; emergency fund: not set up yet.")
    out = tools.run_plan_tools("alice", {"language": "english", "needs_personal_data": False, "search_queries": []})
    assert "age 23" in out["context"]
    assert "emergency fund: not set up yet" in out["context"]
    assert "18,500" not in out["context"]
    assert out["tools_used"] == []


def test_run_plan_tools_personal_snapshot_only_when_planner_requests(monkeypatch):
    import agent.tools as tools

    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SECRET SNAPSHOT")
    monkeypatch.setattr(
        web_lookup,
        "search_web_bundle",
        lambda q: (_ for _ in ()).throw(AssertionError("web search must not run")),
    )
    out = tools.run_plan_tools(
        "alice",
        {"language": "filipino", "needs_personal_data": True, "search_queries": []},
    )
    assert out["context"] == "SECRET SNAPSHOT"
    assert out["web_text"] == ""
    assert out["sources"] == []
    assert out["tools_used"] == ["personal_snapshot"]


def test_run_plan_tools_mixed_keeps_snapshot_out_of_external_queries(monkeypatch):
    import agent.tools as tools

    seen = []

    def fake_search(query):
        seen.append(query)
        if "price" in query:
            return {
                "text": "CRYPTO PRICE (live): Bitcoin = $49,000.00",
                "sources": [
                    {"title": "CoinPaprika", "url": "https://coinpaprika.com/"},
                    {"title": "Dup", "url": "https://coinpaprika.com/"},
                ],
            }
        return {"text": "NEWS item", "sources": [{"title": "News", "url": "https://news.example/btc"}]}

    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SECRET SNAPSHOT")
    monkeypatch.setattr(web_lookup, "search_web_bundle", fake_search)
    out = tools.run_plan_tools(
        "alice",
        {
            "language": "taglish",
            "needs_personal_data": True,
            "search_queries": ["bitcoin price today", "bitcoin news"],
        },
    )
    assert out["context"] == "SECRET SNAPSHOT"
    assert "CRYPTO PRICE (live)" in out["web_text"] and "NEWS item" in out["web_text"]
    assert [s["url"] for s in out["sources"]] == ["https://coinpaprika.com/", "https://news.example/btc"]
    assert out["tools_used"] == ["personal_snapshot", "finance_search"]
    assert all("SECRET" not in q and "alice" not in q for q in seen)
    assert seen == ["bitcoin price today", "bitcoin news"]
