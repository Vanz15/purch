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
        "what is inflation now in Philippines",
        "what is BSP policy rate now",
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

    def fake_urlopen(req, timeout=0, **kwargs):
        seen.append(req.full_url)
        return _Resp(feed)

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("latest BSP rate")
    assert "BSP keeps policy rate (bsp.gov.ph): The central bank held its key rate at 5.25%." in out
    assert "Inflation update (reuters.com): December inflation eased to 2.4%." in out
    assert "bing.com/news/search?format=rss" in seen[0]


def test_search_web_falls_back_to_google_news_feed(monkeypatch):
    calls = []

    def fake_urlopen(req, timeout=0, **kwargs):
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

    def fake_urlopen(req, timeout=0, **kwargs):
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


MIXED_BITCOIN_QUESTION = (
    "Explain how bitcoin works and would you recommend it to my finances "
    "investing to it given that it is low and projected to rise in 4 years?"
)


def test_investment_question_with_explainer_still_needs_web():
    assert web_lookup.needs_web(MIXED_BITCOIN_QUESTION) is True
    assert web_lookup.resolve_query(MIXED_BITCOIN_QUESTION, []) == MIXED_BITCOIN_QUESTION
    # Pure explainer still skips live lookup.
    assert web_lookup.needs_web("how does bitcoin work?") is False


def test_long_mixed_bitcoin_question_returns_live_crypto_line_and_source(monkeypatch):
    def fake_urlopen(req, timeout=0, **kwargs):
        if "coingecko.com" in req.full_url:
            return _Resp(json.dumps({
                "bitcoin": {"usd": 49000, "php": 3150000, "usd_24h_change": 1.5},
            }).encode("utf-8"))
        return _Resp(_rss([]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    bundle = web_lookup.search_web_bundle(MIXED_BITCOIN_QUESTION)
    assert "CRYPTO PRICE (live, fetched just now; source: coingecko.com): Bitcoin = $49,000.00" in bundle["text"]
    assert bundle["sources"][0]["url"] == "https://www.coingecko.com/"


def test_fallback_node_uses_planner_queries_for_tagalog_question(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {}
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda message, history=None: {
            "language": "filipino",
            "needs_personal_data": False,
            "search_queries": ["Philippines inflation rate today"],
            "fallback": False,
        },
    )

    def fake_search(query):
        captured["query"] = query
        return {
            "text": "PHILIPPINES MACRO (World Bank, latest available): inflation 2025: 1.66%",
            "sources": [{"title": "World Bank", "url": "https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG?locations=PH"}],
        }

    monkeypatch.setattr(web_lookup, "search_web_bundle", fake_search)

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["live_web"] = live_web
        captured["context"] = context
        return "ok"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    nodes.fallback_reply_node({"user_id": "alice", "message": "Magkano ang inflation ngayon sa Pilipinas?", "history": []})
    assert captured["query"] == "Philippines inflation rate today"
    assert "PHILIPPINES MACRO" in captured["live_web"]
    assert "REPLY LANGUAGE: filipino" in captured["context"]


def test_fallback_node_skips_web_when_planner_returns_no_queries(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {}
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda message, history=None: {
            "language": "english",
            "needs_personal_data": True,
            "search_queries": [],
            "fallback": False,
        },
    )
    monkeypatch.setattr(
        web_lookup,
        "search_web_bundle",
        lambda q: (_ for _ in ()).throw(AssertionError("search should not run")),
    )

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["live_web"] = live_web
        captured["context"] = context
        return "ok"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    nodes.fallback_reply_node({"user_id": "alice", "message": "What is my balance?", "history": []})
    assert captured["live_web"] == ""
    assert "SNAP" in captured["context"]
    assert "WEB LOOKUP" not in captured["context"]


def test_fallback_node_omits_personal_snapshot_when_planner_says_not_needed(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {}
    snapshot_calls = []
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: snapshot_calls.append(uid) or "SHOULD NOT LOAD")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda message, history=None: {
            "language": "english",
            "needs_personal_data": False,
            "search_queries": [],
            "fallback": False,
        },
    )

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["context"] = context
        captured["live_web"] = live_web
        return "ok"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    nodes.fallback_reply_node({"user_id": "alice", "message": "Explain how bitcoin works", "history": []})
    assert snapshot_calls == []
    assert captured["context"] == ""
    assert captured["live_web"] == ""


def test_fallback_node_runs_multiple_planner_queries_and_merges(monkeypatch):
    import agent.nodes as nodes
    import agent.planner as planner

    captured = {"queries": []}
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(
        planner,
        "plan_or_fallback",
        lambda message, history=None: {
            "language": "taglish",
            "needs_personal_data": True,
            "search_queries": ["bitcoin price today", "bitcoin news"],
            "fallback": False,
        },
    )

    def fake_search(query):
        captured["queries"].append(query)
        if "price" in query:
            return {
                "text": "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): Bitcoin = $49,000.00",
                "sources": [{"title": "CoinPaprika", "url": "https://coinpaprika.com/"}],
            }
        return {
            "text": "- Bitcoin news item",
            "sources": [{"title": "News", "url": "https://news.example/btc"}],
        }

    monkeypatch.setattr(web_lookup, "search_web_bundle", fake_search)

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["live_web"] = live_web
        return "ok"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    nodes.fallback_reply_node({"user_id": "alice", "message": "Ok ba mag-invest sa bitcoin ngayon?", "history": []})
    assert captured["queries"] == ["bitcoin price today", "bitcoin news"]
    assert "CRYPTO PRICE (live" in captured["live_web"]
    assert "Bitcoin news item" in captured["live_web"]


def test_fallback_node_passes_live_result_for_mixed_bitcoin_question(monkeypatch):
    import agent.nodes as nodes

    captured = {}
    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(
        web_lookup,
        "search_web_bundle",
        lambda q: {
            "text": "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): Bitcoin = $49,000.00",
            "sources": [{"title": "CoinPaprika", "url": "https://coinpaprika.com/"}],
        },
    )

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["live_web"] = live_web
        captured["context"] = context
        return "ok"

    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    nodes.fallback_reply_node({"user_id": "alice", "message": MIXED_BITCOIN_QUESTION, "history": []})
    assert "CRYPTO PRICE (live" in captured["live_web"]
    assert "Bitcoin = $49,000.00" in captured["live_web"]


def test_search_web_bundle_includes_live_macro_and_sources(monkeypatch):
    monkeypatch.setattr(web_lookup, "_macro_cache", {})

    def fake_urlopen(req, timeout=0, **kwargs):
        if "worldbank.org" in req.full_url:
            return _Resp(json.dumps([
                {"page": 1},
                [{"date": "2025", "value": 1.66}],
            ]).encode("utf-8"))
        return _Resp(_rss([]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    bundle = web_lookup.search_web_bundle("what is the current inflation rate in the Philippines")
    assert "PHILIPPINES MACRO (World Bank, latest available): inflation 2025: 1.66%" in bundle["text"]
    urls = [s["url"] for s in bundle["sources"]]
    assert any("FP.CPI.TOTL.ZG" in u for u in urls)
    assert any("psa.gov.ph" in u for u in urls)


def test_search_web_bundle_news_items_are_clickable_sources(monkeypatch):
    feed = _rss([(
        "BSP keeps policy rate",
        "https://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3A%2F%2Fwww.bsp.gov.ph%2Fnews",
        "The central bank held its key rate at 5.25%.",
    )])

    def fake_urlopen(req, timeout=0, **kwargs):
        return _Resp(feed)

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    # fx/crypto/macro paths would call external APIs; keep query generic finance news.
    bundle = web_lookup.search_web_bundle("latest news about the Philippine economy")
    assert "BSP keeps policy rate" in bundle["text"]
    assert any(s["url"] == "https://www.bsp.gov.ph/news" for s in bundle["sources"])


def test_web_probe_reports_each_source_and_uses_certifi(monkeypatch):
    def fake_urlopen(req, timeout=0, context=None, **kwargs):
        if "coingecko.com" in req.full_url:
            return _Resp(b'{"bitcoin":{"usd":1}}')
        raise OSError("blocked")

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.probe()
    assert out["ca"] == "certifi"
    by_source = {row["source"]: row for row in out["sources"]}
    assert by_source["worldbank"]["ok"] is False
    assert by_source["coingecko"]["ok"] is True
    assert by_source["bing_news"]["ok"] is False
    assert "blocked" in by_source["bing_news"]["error"]


def test_followup_check_resolves_earlier_live_question():
    history = [
        {"role": "user", "content": "what is the price of bitcoin right now?"},
        {"role": "assistant", "content": "Can't check online right now."},
    ]
    assert web_lookup.resolve_query("yes check again", history) == "what is the price of bitcoin right now?"
    assert web_lookup.resolve_query("check again", history) == "what is the price of bitcoin right now?"
    assert web_lookup.resolve_query("what is the price of ethereum now?", history) == "what is the price of ethereum now?"
    assert web_lookup.resolve_query("yes check again", []) == ""
    assert web_lookup.resolve_query(
        "check again", [{"role": "user", "content": "should I buy a laptop?"}]
    ) == ""


def test_search_web_prepends_live_crypto_price(monkeypatch):
    def fake_urlopen(req, timeout=0, **kwargs):
        if "coingecko.com" in req.full_url:
            return _Resp(json.dumps({
                "bitcoin": {"usd": 49201, "php": 3169783, "usd_24h_change": 1.9148},
            }).encode("utf-8"))
        return _Resp(_rss([("Bitcoin moves higher", "https://news.example/btc", "BTC gained today.")]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("what is the price of bitcoin right now")
    assert out.startswith(
        "CRYPTO PRICE (live, fetched just now; source: coingecko.com): "
        "Bitcoin = $49,201.00; ₱3,169,783.00; 24h +1.91%"
    )
    assert "Bitcoin moves higher" in out


def test_crypto_price_falls_back_to_coinpaprika_when_coingecko_429(monkeypatch):
    def fake_urlopen(req, timeout=0, **kwargs):
        if "coingecko.com" in req.full_url:
            raise OSError("429 Too Many Requests")
        if "coinpaprika.com" in req.full_url:
            return _Resp(json.dumps({
                "quotes": {
                    "USD": {"price": 49000, "percent_change_24h": 1.5},
                    "PHP": {"price": 3150000},
                }
            }).encode("utf-8"))
        return _Resp(_rss([]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("what is the price of bitcoin right now")
    assert out.startswith(
        "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): "
        "Bitcoin = $49,000.00; ₱3,150,000.00; 24h +1.50%"
    )


def test_crypto_price_falls_back_to_blockchain_ticker(monkeypatch):
    def fake_urlopen(req, timeout=0, **kwargs):
        url = req.full_url
        if "blockchain.info" in url:
            return _Resp(json.dumps({
                "USD": {"last": 50000},
                "PHP": {"last": 3200000},
            }).encode("utf-8"))
        raise OSError("blocked")

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("bitcoin price today")
    assert out.startswith(
        "CRYPTO PRICE (live, fetched just now; source: blockchain.info): "
        "Bitcoin = $50,000.00; ₱3,200,000.00"
    )


def test_crypto_price_falls_back_to_binance_with_fx(monkeypatch):
    monkeypatch.setattr(web_lookup, "_fx_cache", None)

    def fake_urlopen(req, timeout=0, **kwargs):
        url = req.full_url
        if "open.er-api.com" in url:
            return _Resp(json.dumps({"rates": {"PHP": 64.0}}).encode("utf-8"))
        if "binance.com" in url and "ETHUSDT" in url:
            return _Resp(json.dumps({"lastPrice": "2000", "priceChangePercent": "3.50"}).encode("utf-8"))
        raise OSError("blocked")

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("ethereum price today")
    assert out.startswith(
        "CRYPTO PRICE (live, fetched just now; source: binance.com): "
        "Ethereum = $2,000.00; ₱128,000.00; 24h +3.50%"
    )


def test_crypto_price_falls_back_to_yahoo_finance(monkeypatch):
    def fake_urlopen(req, timeout=0, **kwargs):
        url = req.full_url
        if "coingecko.com" in url:
            raise OSError("blocked")
        if "PHP=X" in url:
            return _Resp(json.dumps({
                "chart": {"result": [{"meta": {"regularMarketPrice": 64.343}}]}
            }).encode("utf-8"))
        if "BTC-USD" in url:
            return _Resp(json.dumps({
                "chart": {"result": [{"meta": {
                    "regularMarketPrice": 50000,
                    "chartPreviousClose": 49000,
                }}]}
            }).encode("utf-8"))
        return _Resp(_rss([]))

    monkeypatch.setattr(web_lookup.urllib.request, "urlopen", fake_urlopen)
    out = web_lookup.search_web("bitcoin price today")
    assert out.startswith(
        "CRYPTO PRICE (live, fetched just now; source: finance.yahoo.com): "
        "Bitcoin = $50,000.00; ₱3,217,150.00; 24h +2.04%"
    )


# ── money rules mirror the Plan page ─────────────────────────────────────


def test_profile_lines_include_age_pay_frequency_and_emergency_fund_gap():
    import agent.planner as _planner  # noqa: F401 - ensure sys.path
    profile = {
        "display_name": "Aivan",
        "age": 23,
        "income_sources": [{"name": "Salary", "amount": 18500, "frequency": "semimonthly", "paydays": [15, 30]}],
        "monthly_income": 18500,
        "ef_current": 0,
        "ef_target": 0,
    }
    text = "\n".join(advisor_context._profile_lines(profile))
    assert "age 23" in text
    assert "Salary: paid twice a month on day(s) 15, 30" in text
    assert "EMERGENCY FUND: not set up yet" in text
    card = advisor_context._profile_lines(profile)
    assert any("age 23" in x for x in card)


def test_profile_card_has_age_and_emergency_fund_without_balances(monkeypatch):
    monkeypatch.setattr(advisor_context, "_load_profile", lambda uid: {
        "display_name": "Aivan", "age": 23, "ef_current": 0, "ef_target": 0,
        "income_sources": [{"name": "Salary", "amount": 18500, "frequency": "weekly", "paydays": []}],
    })
    card = advisor_context.profile_card("alice")
    assert "age 23" in card
    assert "paid weekly" in card
    assert "emergency fund: not set up yet" in card
    assert "18,500" not in card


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

    def fake_reply(message, tone, history, context="", live_web=""):
        captured["context"] = context
        captured["live_web"] = live_web
        return "ok"

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(web_lookup, "needs_web", lambda msg: True)

    monkeypatch.setattr(
        web_lookup,
        "search_web_bundle",
        lambda msg: {"text": "- BSP: rate held at 5.25%", "sources": [{"title": "BSP", "url": "https://www.bsp.gov.ph/"}]},
    )
    nodes.fallback_reply_node({"user_id": "alice", "message": "latest BSP rate?", "history": []})
    assert "BSP: rate held at 5.25%" in captured["live_web"]
    assert "SNAP" in captured["context"]

    monkeypatch.setattr(web_lookup, "search_web_bundle", lambda msg: {"text": "", "sources": []})
    nodes.fallback_reply_node({"user_id": "alice", "message": "latest BSP rate?", "history": []})
    assert captured["live_web"] == ""
    assert "WEB LOOKUP" in captured["context"]
    assert "could not check online" in captured["context"]


def test_fallback_node_check_again_followup_reruns_lookup(monkeypatch):
    import agent.nodes as nodes

    captured = {}

    def fake_search(query):
        captured["query"] = query
        return {"text": "- Bitcoin live price line", "sources": []}

    def fake_reply(message, tone, history=None, context="", live_web=""):
        captured["context"] = context
        captured["live_web"] = live_web
        return "ok"

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(nodes, "generate_fallback_reply", fake_reply)
    monkeypatch.setattr(advisor_context, "build_user_snapshot", lambda uid: "SNAP")
    monkeypatch.setattr(web_lookup, "search_web_bundle", fake_search)

    history = [
        {"role": "user", "content": "what is the price of bitcoin right now?"},
        {"role": "assistant", "content": "Can't check online right now."},
    ]
    nodes.fallback_reply_node({"user_id": "alice", "message": "yes check again", "history": history})
    assert captured["query"] == "what is the price of bitcoin right now?"
    assert "Bitcoin live price line" in captured["live_web"]
