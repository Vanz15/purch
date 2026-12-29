"""Opt-in live smoke tests against production.

Run: PURCH_LIVE_TESTS=1 pytest tests/test_live_app.py -q
Checks that the deployed backend runs live lookup + advisor for the exact
mixed Bitcoin explainer/investment question from the app.
"""
import json
import os
import re
import ssl
import time
import urllib.parse
import urllib.request

import pytest

pytestmark = pytest.mark.skipif(
    os.getenv("PURCH_LIVE_TESTS") != "1",
    reason="set PURCH_LIVE_TESTS=1 to hit production",
)

API = "https://purch-api.onrender.com"
WEB = "https://the-purch.vercel.app"
EXACT_Q = (
    "Explain how bitcoin works and would you recommend it to my finances "
    "investing to it given that it is low and projected to rise in 4 years?"
)


def _get(url: str, timeout: float = 120, attempts: int = 3) -> tuple[int, str]:
    try:
        import certifi

        ctx = ssl.create_default_context(cafile=certifi.where())
    except Exception:
        ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"User-Agent": "PurchLiveTest/1.0"})
    last: Exception | None = None
    for i in range(attempts):
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return resp.status, resp.read().decode("utf-8", "replace")
        except Exception as exc:
            last = exc
            code = getattr(exc, "code", None)
            # Render returns a short 502/503/504 while an instance restarts.
            if i == attempts - 1 or (code is not None and code not in (502, 503, 504)):
                raise
            time.sleep(3 * (i + 1))
    raise last or RuntimeError("request failed")


def test_live_backend_version_and_stream_route():
    status, body = _get(f"{API}/openapi.json", timeout=45)
    assert status == 200
    spec = json.loads(body)
    assert int(str(spec["info"]["version"])) >= 27
    assert "/api/chat/stream" in spec["paths"]


def test_live_mixed_bitcoin_question_gets_live_price_and_sources():
    url = f"{API}/health/web?q={urllib.parse.quote(EXACT_Q)}&advise=1"
    status, body = _get(url, timeout=150)
    assert status == 200
    data = json.loads(body)
    assert int(str(data.get("version"))) >= 27
    assert data.get("needs_web") is True
    preview = data.get("search_preview") or ""
    assert "CRYPTO PRICE (live, fetched just now" in preview
    assert "Bitcoin = $" in preview
    sources = data.get("sources_preview") or []
    assert any(str(s.get("url", "")).startswith("https://") for s in sources)
    advice = data.get("advice_preview") or ""
    assert advice.strip()
    low = advice.lower()
    assert "no live web results" not in low
    assert "can't quote" not in low and "can't check online" not in low
    m_usd = re.search(r"Bitcoin = \$([\d,]+)", preview)
    assert m_usd, preview[:240]
    m_php = re.search(r"₱([\d,]+)", preview)
    assert m_usd.group(1) in advice or (m_php and m_php.group(1) in advice), advice[:600]


def test_live_philippines_inflation_question_gets_data_and_sources():
    q = "what is inflation now in Philippines"
    url = f"{API}/health/web?q={urllib.parse.quote(q)}&advise=1"
    status, body = _get(url, timeout=150)
    assert status == 200
    data = json.loads(body)
    assert int(str(data.get("version"))) >= 27
    assert data.get("needs_web") is True
    preview = data.get("search_preview") or ""
    assert "PHILIPPINES MACRO (World Bank" in preview or "PHILIPPINES MACRO" in preview
    urls = [str(s.get("url", "")) for s in (data.get("sources_preview") or [])]
    assert any("worldbank.org" in u for u in urls)
    assert any("psa.gov.ph" in u or "bsp.gov.ph" in u for u in urls)
    advice = (data.get("advice_preview") or "").lower()
    assert advice.strip()
    assert "no live data" not in advice and "couldn't check online" not in advice


def test_live_tagalog_inflation_question_gets_live_data_and_filipino_reply():
    q = "Magkano ang inflation ngayon sa Pilipinas?"
    url = f"{API}/health/web?q={urllib.parse.quote(q)}&advise=1"
    status, body = _get(url, timeout=150)
    assert status == 200
    data = json.loads(body)
    assert int(str(data.get("version"))) >= 30
    advice = data.get("advice_preview") or ""
    low = advice.lower()
    assert advice.strip()
    assert "no live data" not in low and "couldn't check online" not in low
    assert "1.66" in advice or "world bank" in low or "inflation" in low
    assert any(w in low for w in (" ang ", " ng ", " sa ", "mga "))


def test_live_taglish_bitcoin_advice_quotes_live_price():
    q = "Ok ba mag-invest sa bitcoin ngayon?"
    url = f"{API}/health/web?q={urllib.parse.quote(q)}&advise=1"
    status, body = _get(url, timeout=150)
    assert status == 200
    data = json.loads(body)
    assert int(str(data.get("version"))) >= 31
    preview = data.get("search_preview") or ""
    assert "CRYPTO PRICE (live, fetched just now" in preview
    m_usd = re.search(r"Bitcoin = \$([\d,]+)", preview)
    m_php = re.search(r"₱([\d,]+)", preview)
    assert m_usd, preview[:240]
    advice = data.get("advice_preview") or ""
    low = advice.lower()
    assert advice.strip()
    assert "no live" not in low and "can't check online" not in low
    assert m_usd.group(1) in advice or (m_php and m_php.group(1) in advice), advice[:600]
    assert any(w in low for w in (" ang ", " ng ", " sa ", "mga ", "hindi ", "ba ")), advice[:300]


def test_live_salary_breakdown_question_answers_after_timeout_fix():
    q = "now, how can i break that down into categories (which of which to go to) to spend it wisely"
    url = f"{API}/health/web?q={urllib.parse.quote(q)}&advise=1"
    status, body = _get(url, timeout=170)
    assert status == 200
    data = json.loads(body)
    assert int(str(data.get("version"))) >= 33
    advice = data.get("advice_preview") or ""
    assert len(advice.strip()) > 60
    low = advice.lower()
    assert "couldn't reach the advisor" not in low
    assert "could not reach the advisor" not in low
    assert any(w in low for w in ("categor", "budget", "spend", "savings", "needs", "wants"))


def test_live_frontend_chat_page_serves():
    status, html = _get(f"{WEB}/chat", timeout=45)
    assert status == 200
    assert "<html" in html.lower()
