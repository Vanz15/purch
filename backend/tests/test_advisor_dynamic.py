"""Dynamic advisor: web lookup, money rules in the snapshot, honest failure notes."""
import json
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import advisor_context, web_lookup  # noqa: E402


# ── web lookup ────────────────────────────────────────────────────────────


def test_needs_web_only_for_time_sensitive_questions():
    for msg in (
        "what is the latest BSP interest rate?",
        "how much is an iPhone 17?",
        "USD to PHP exchange rate today",
        "current inflation rate in the Philippines",
        "2026 SSS contribution table",
        "what is the price of bitcoin right now",
        "iPhone 17 price Philippines",
    ):
        assert web_lookup.needs_web(msg), msg

    for msg in (
        "how much is left in my food budget?",
        "should I buy a laptop?",
        "how do I save more each month?",
        "coffee 150 gcash",
        "what is my wallet balance?",
        "why is my budget short this month?",
        "what is inflation?",
        "how does bitcoin work?",
        "explain how bitcoin works",
    ):
        assert not web_lookup.needs_web(msg), msg


def _rss(items: list[tuple[str, str, str]]) -> bytes:
    body = "".join(
        f"<item><title>{t}</title><link>{link}</link><description>{d}</description></item>"
        for t, link, d in items
    )
    return f"<rss><channel>{body}</channel></rss>".encode("utf-8")


class _Resp:
    def __init__(self, payload: bytes):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, n):
        return self.payload


def test_search_web_extracts_rss_snippets(monkeypatch):
    feed = _rss([
        ("BSP keeps policy rate", "https://www.bsp.gov.ph/monetary", "The central bank held its key rate at 5.25%."),
        ("Inflation update", "https://www.reuters.com/world/asia", "December inflation eased to 2.4%."),
    ])
    seen = []

    def fake_urlopen(req, timeout=0):
        seen.append(req.full_url)
        return _Resp(feed)

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("latest BSP rate")
    assert "BSP keeps policy rate (bsp.gov.ph): The central bank held its key rate at 5.25%." in out
    assert "Inflation update (reuters.com): December inflation eased to 2.4%." in out
    assert "bing.com/news/search?format=rss" in seen[0]


def test_search_web_falls_back_to_google_news_feed(monkeypatch):
    calls = []

    def fake_urlopen(req, timeout=0):
        calls.append(req.full_url)
        if "news.google.com" in req.full_url:
            return _Resp(_rss([("BSP holds rates - PNA", "https://news.google.com/rss/articles/x", "Policy rate stays at 5.5%.")]))
        return _Resp(_rss([]))  # empty Bing feed → Google News fallback

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("BSP rate news")
    assert "Policy rate stays at 5.5%." in out
    assert len(calls) == 2


def test_search_web_prepends_live_fx_rate(monkeypatch):
    calls = []

    def fake_urlopen(req, timeout=0):
        calls.append(req.full_url)
        if "open.er-api.com" in req.full_url:
            return _Resp(json.dumps({
                "result": "success",
                "time_last_update_utc": "Tue, 29 Dec 2026 00:02:31 +0000",
                "rates": {"PHP": 64.45},
            }).encode("utf-8"))
        return _Resp(_rss([("Peso steady vs dollar", "https://news.example/ph", "The peso closed at 64.45.")]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("USD to PHP exchange rate today")
    assert out.startswith("FX RATE (live, fetched just now): 1 USD = PHP 64.45")
    assert "open.er-api.com" in calls[0]
    assert "Peso steady vs dollar" in out


def test_search_web_fails_soft(monkeypatch):
    def boom(*a, **k):
        raise OSError("blocked")

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", boom)
    assert web_lookup.search_web("anything") == ""


# ── money rules mirror the Plan page ─────────────────────────────────────


def test_money_rules_include_investment_cap_and_savings_rate():
    profile = {
        "monthly_income": 30000,
        "essential_spending": 12000,
        "wants_spending": 4000,
        "giving_spending": 1000,
        "commitments": [{"name": "Car", "amount": 2000, "due_day": 5}],
        "investments": ["crypto"],
        "risk_cap_pct": 5,
        "risk_reaction": "sell_all",
        "categories": [],
        "rules_accepted": True,
    }
    rules = advisor_context._money_rules(profile, 30000, 2000)
    text = " ".join(rules)
    assert "Pay yourself first" in text
    assert "No new consumer debt while balances remain" in text
    assert "emergency fund is only for job loss, illness, or essential repair" in text
    assert "capped at 5% of total money" in text
    assert "At least half of every raise or bonus" in text
    assert "Start investing small and automatic" in text


def test_money_rules_no_investments_low_savings_rate():
    profile = {
        "monthly_income": 20000,
        "essential_spending": 15000,
        "wants_spending": 4000,
        "giving_spending": 0,
        "commitments": [],
        "investments": [],
        "risk_cap_pct": 0,
        "risk_reaction": "hold",
    }
    rules = advisor_context._money_rules(profile, 20000, 0)
    text = " ".join(rules)
    assert "No new consumer debt or BNPL" in text
    assert "No investments yet" in text
    assert "lift your savings rate toward 20%" in text
    assert "Keep long-term money invested" in text


def test_profile_lines_include_rules_and_monthly_plan():
    profile = {
        "display_name": "Aivan",
        "monthly_income": 30000,
        "essential_spending": 12000,
        "wants_spending": 4000,
        "giving_spending": 1000,
        "commitments": [{"name": "Car", "amount": 2000, "due_day": 5}],
        "investments": ["uitf"],
        "risk_cap_pct": 0,
        "risk_reaction": "hold",
        "rules_accepted": True,
    }
    out = "\n".join(advisor_context._profile_lines(profile))
    assert "USER'S OWN MONEY RULES (accepted)" in out
    assert "MONTHLY PLAN:" in out
    assert "surplus ₱11,000.00" in out
    assert "Long-term investing: UITFs / mutual funds" in out


# ── fallback node web context ────────────────────────────────────────────


def test_fallback_node_passes_web_results_or_honest_failure(monkeypatch):
    import agent.nodes as nodes

    captured = {}

    def fake_reply(message, tone, history, context=""):
        captured["context"] = context
        return "ok"

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(web_lookup, "needs_web", lambda msg: True)

    monkeypatch.setattr(web_lookup, "search_web", lambda msg: "- BSP: rate held at 5.25%")
    nodes.fallback_reply_node({"user_id": "alice", "message": "latest BSP rate?", "history": []})
    assert "WEB RESULTS" in captured["context"]
    assert "BSP: rate held at 5.25%" in captured["context"]
    assert "SNAP" in captured["context"]

    monkeypatch.setattr(web_lookup, "search_web", lambda msg: "")
    nodes.fallback_reply_node({"user_id": "alice", "message": "latest BSP rate?", "history": []})
    assert "WEB LOOKUP" in captured["context"]
    assert "could not check online" in captured["context"]
    assert "WEB RESULTS" not in captured["context"]
