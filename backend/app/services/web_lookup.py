"""Tiny dependency-free web lookup for time-sensitive advisor questions.

Uses Bing's public RSS search feeds (no API key), falling back to Bing News
RSS. Best-effort: returns "" on any failure or block so the advisor can still
answer and say clearly that it could not check online.
"""

from __future__ import annotations

import html
import json
import re
import urllib.parse
import urllib.request

# Time-sensitive / factual questions worth a live check. Personal spending
# questions are handled by the snapshot, so they are excluded below.
_TRIGGER = re.compile(
    r"\b(?:latest|current(?:ly)?|today|right now|this (?:week|month|year)|202[5-9]|"
    r"price(?:s)?|presyo|inflation (?:rate|report|figure)|exchange rate|forex|usd|dollar|peso (?:to|rate)|"
    r"forecast|news|interest rate|stock price|market|bitcoin|ethereum|crypto price|"
    r"bdo|bpi|unionbank|maybank|sss|pag-?ibig|philhealth|bir|"
    r"contribution(?:s)? (?:rate|table|for)|tax (?:rate|bracket|table)|"
    r"electricity rate|gas price|fuel price)\b",
    re.I,
)
_HOW_MUCH_RE = re.compile(
    r"\bhow much (?:is|are|does|do) (?!(?:i|we|you|left|remaining|spent|in my|in our|for my|for our)\b)",
    re.I,
)
_PERSONAL_RE = re.compile(
    r"\b(?:my|our|budget|wallet|spent|spending|left|owe|owed|balance|gcash|maya|paypal)\b",
    re.I,
)
# Educational explainers ("how does bitcoin work?", "what is a mutual fund?")
# do not need live news unless they also ask about current prices/rates/news.
_EXPLAINER_RE = re.compile(
    r"^(?:what\s+(?:is|are)\b|how\s+(?:does|do|did)\b.*\bwork(?:s|ed)?\b|"
    r"explain\b|tell\s+me\s+about\b|why\s+(?:does|do|is|are)\b)",
    re.I,
)
_LIVE_CUE_RE = re.compile(
    r"\b(?:latest|current(?:ly)?|today|right now|this (?:week|month|year)|202[5-9]|"
    r"price(?:s)?|presyo|exchange rate|forex|news|forecast|interest rate|"
    r"stock price|market|how much)\b",
    re.I,
)
# Finance topics that are externally verifiable even when the user says "my"
# ("what is the current BDO rate for my savings?").
_EXTERNAL_RE = re.compile(
    r"\b(?:price(?:s)?|presyo|inflation (?:rate|report|figure)|exchange rate|forex|usd|dollar|peso (?:to|rate)|"
    r"forecast|news|interest rate|stock price|market|bitcoin|ethereum|crypto price|"
    r"bdo|bpi|unionbank|maybank|sss|pag-?ibig|philhealth|bir|"
    r"contribution(?:s)? (?:rate|table|for)|tax (?:rate|bracket|table)|"
    r"electricity rate|gas price|fuel price)\b",
    re.I,
)

_UA = "PurchAssistant/1.0 (https://the-purch.vercel.app; contact: aivann.martinez@gmail.com)"
# Bing News + Google News RSS are reliable for bots; Bing's general web RSS
# serves junk results to automated clients, so it is deliberately not used.
_BING_NEWS_RSS = "https://www.bing.com/news/search?format=rss&setlang=en&cc=PH&q="
_GOOGLE_NEWS_RSS = "https://news.google.com/rss/search?hl=en-PH&gl=PH&ceid=PH:en&q="
_FX_API = "https://open.er-api.com/v6/latest/"
_ITEM_RE = re.compile(r"<item>(.*?)</item>", re.S)
_TITLE_RE = re.compile(r"<title>(.*?)</title>", re.S)
_DESC_RE = re.compile(r"<description>(.*?)</description>", re.S)
_LINK_RE = re.compile(r"<link>(.*?)</link>", re.S)
_SOURCE_RE = re.compile(r"<(?:News:)?[Ss]ource[^>]*>(.*?)</(?:News:)?[Ss]ource>", re.S)
_TAG_RE = re.compile(r"<[^>]+>")
_CDATA_RE = re.compile(r"<!\[CDATA\[(.*?)\]\]>", re.S)
_FX_CURRENCIES = {
    "usd": "USD", "dollar": "USD", "dollars": "USD", "eur": "EUR", "euro": "EUR", "euros": "EUR",
    "gbp": "GBP", "pound": "GBP", "pounds": "GBP", "jpy": "JPY", "yen": "JPY", "sgd": "SGD",
    "aud": "AUD", "cad": "CAD", "chf": "CHF", "hkd": "HKD", "aed": "AED", "sar": "SAR",
    "cny": "CNY", "yuan": "CNY", "krw": "KRW", "thb": "THB", "myr": "MYR", "idr": "IDR",
}


def needs_web(message: str) -> bool:
    text = message or ""
    if not (_TRIGGER.search(text) or _HOW_MUCH_RE.search(text)):
        return False
    if _EXPLAINER_RE.search(text) and not _LIVE_CUE_RE.search(text):
        return False
    # Personal questions ("why is my budget short this month?") are answered
    # from the snapshot, not the web — unless they name an external rate/price.
    if _PERSONAL_RE.search(text) and not _EXTERNAL_RE.search(text):
        return False
    # "How much is an iPhone 17?" needs live prices; "how much is left in my
    # food budget?" is a personal-data question and must not hit the web.
    if _HOW_MUCH_RE.search(text) and _PERSONAL_RE.search(text):
        return False
    return True


def _clean(raw: str, limit: int) -> str:
    text = _CDATA_RE.sub(r"\1", raw or "")
    # Unescape first so escaped markup (e.g. Google News' &lt;a href=...&gt;)
    # is removed as a tag instead of leaking into the snippet as text.
    text = html.unescape(text)
    text = _TAG_RE.sub(" ", text)
    text = " ".join(html.unescape(text).split())
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


def _source(block: str) -> str:
    """Publisher name, or the destination domain decoded from a redirect link."""
    try:
        src_m = _SOURCE_RE.search(block)
        if src_m:
            return _clean(src_m.group(1), 40)
        link_m = _LINK_RE.search(block)
        if not link_m:
            return ""
        link = html.unescape(_CDATA_RE.sub(r"\1", link_m.group(1))).strip()
        parsed = urllib.parse.urlparse(link)
        qs = urllib.parse.parse_qs(parsed.query)
        target = (qs.get("url") or [link])[0]
        host = urllib.parse.urlparse(target).netloc.lower()
        host = host[4:] if host.startswith("www.") else host
        return host if host and len(host) <= 40 else ""
    except Exception:
        return ""


def _fx_line(query: str) -> str:
    """Exact live FX rate for 'USD to PHP' style questions (best-effort)."""
    low = (query or "").lower()
    if not re.search(r"\b(?:exchange rate|forex|convert|to php|in php|to peso|in peso|usd|dollar|euro|eur|yen|jpy|gbp|pound|sgd|aud|cad|chf|hkd|aed|sar|cny|yuan|krw|thb|myr|idr)\b", low):
        return ""
    base = ""
    for word, code in _FX_CURRENCIES.items():
        if re.search(rf"\b{re.escape(word)}\b", low):
            base = code
            break
    if not base:
        return ""
    try:
        req = urllib.request.Request(_FX_API + base, headers={"User-Agent": _UA, "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=6.0) as resp:
            data = json.loads(resp.read(200_000).decode("utf-8", "replace"))
        rate = ((data or {}).get("rates") or {}).get("PHP")
        if not rate:
            return ""
        updated = str(data.get("time_last_update_utc") or "").strip()
        return (
            f"FX RATE (live, fetched just now): 1 {base} = PHP {float(rate):,.2f}"
            + (f" (updated {updated}; source: open.er-api.com)" if updated else " (source: open.er-api.com)")
        )
    except Exception:
        return ""


def _fetch_feed(url: str, timeout: float = 7.0) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _UA,
            "Accept": "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(700_000).decode("utf-8", "replace")


def _parse_items(body: str, max_results: int) -> list[str]:
    lines: list[str] = []
    for block in _ITEM_RE.findall(body or ""):
        title_m = _TITLE_RE.search(block)
        desc_m = _DESC_RE.search(block)
        title = _clean(title_m.group(1), 115) if title_m else ""
        desc = _clean(desc_m.group(1), 230) if desc_m else ""
        if not title or len(title) < 8:
            continue
        source = _source(block)
        if source:
            for sep in (" - ", " | "):
                suffix = f"{sep}{source}"
                if title.endswith(suffix):
                    title = title[: -len(suffix)].rstrip()
                    break
        src = f" ({source})" if source else ""
        lines.append(f"- {title}{src}: {desc}" if desc else f"- {title}{src}")
        if len(lines) >= max_results:
            break
    return lines


def search_web(query: str, max_results: int = 4, max_chars: int = 1200) -> str:
    """Return short web snippets for `query`, or "" if unavailable."""
    text = (query or "").strip()
    q = urllib.parse.quote_plus(text[:200])
    if not q:
        return ""
    parts: list[str] = []
    fx = _fx_line(text)
    if fx:
        parts.append(fx)
    # News first (fresh, dated, and bot-friendly); Google News as fallback.
    for base in (_BING_NEWS_RSS, _GOOGLE_NEWS_RSS):
        try:
            body = _fetch_feed(base + q)
            lines = _parse_items(body, max_results)
            if lines:
                parts.extend(lines)
                break
        except Exception:
            continue
    return "\n".join(parts)[:max_chars]
