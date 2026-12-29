"""Tiny dependency-free web lookup for time-sensitive advisor questions.

Uses Bing's public RSS search feeds (no API key), falling back to Bing News
RSS. Best-effort: returns "" on any failure or block so the advisor can still
answer and say clearly that it could not check online.
"""

from __future__ import annotations

import html
import json
import logging
import re
import ssl
import time
import urllib.parse
import urllib.request

logger = logging.getLogger("purch.web")

# Render's minimal Python image may not expose a system CA bundle to urllib,
# while OpenAI/httpx work via certifi. Use certifi explicitly so outbound RSS /
# FX / crypto lookups verify HTTPS on Render too.
try:
    import certifi

    _SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
    _CA_SOURCE = "certifi"
except Exception:  # pragma: no cover - certifi is installed via openai/requests
    _SSL_CONTEXT = ssl.create_default_context()
    _CA_SOURCE = "system"


def _open_url(req: urllib.request.Request, timeout: float):
    return urllib.request.urlopen(req, timeout=timeout, context=_SSL_CONTEXT)

# Time-sensitive / factual questions worth a live check. Personal spending
# questions are handled by the snapshot, so they are excluded below.
_TRIGGER = re.compile(
    r"\b(?:latest|current(?:ly)?|today|right now|this (?:week|month|year)|202[5-9]|"
    r"price(?:s)?|presyo|inflation(?: rate| report| figure)?|exchange rate|forex|usd|dollar|peso (?:to|rate)|"
    r"forecast|news|interest rate|stock price|market|bitcoin|ethereum|crypto price|"
    r"gdp|unemployment rate|economic growth|economy|cpi|lending rate|"
    r"bsp|bangko sentral|policy rate|bdo|bpi|unionbank|maybank|sss|pag-?ibig|philhealth|bir|"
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
    r"\b(?:latest|current(?:ly)?|today|right now|now|this (?:week|month|year)|202[5-9]|"
    r"price(?:s)?|presyo|exchange rate|forex|news|forecast|interest rate|"
    r"stock price|market|how much|inflation rate|unemployment rate|gdp|economic growth|economy|cpi|lending rate|"
    r"philippines|philippine|bsp|bangko sentral|policy rate|"
    r"invest(?:ing|ment|ments|ed|or)?|recommend(?:ation)?|should\s+i|worth\s+it|projected|projection|"
    r"rise|drop|crash|pump|dump|bull(?:ish)?|bear(?:ish)?|portfolio|exposure|undervalued|overvalued|"
    r"cheap|expensive)\b",
    re.I,
)
# Finance topics that are externally verifiable even when the user says "my"
# ("what is the current BDO rate for my savings?").
_EXTERNAL_RE = re.compile(
    r"\b(?:price(?:s)?|presyo|inflation(?: rate| report| figure)?|exchange rate|forex|usd|dollar|peso (?:to|rate)|"
    r"forecast|news|interest rate|stock price|market|bitcoin|ethereum|crypto price|"
    r"gdp|unemployment rate|economic growth|economy|cpi|lending rate|"
    r"bsp|bangko sentral|policy rate|bdo|bpi|unionbank|maybank|sss|pag-?ibig|philhealth|bir|"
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
_CRYPTO_API = "https://api.coingecko.com/api/v3/simple/price"
_COINPAPRIKA_API = "https://api.coinpaprika.com/v1/tickers"
_YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/"
_BLOCKCHAIN_TICKER = "https://blockchain.info/ticker"
_BINANCE_24H = "https://api.binance.com/api/v3/ticker/24hr?symbol="
_COINLORE_TICKER = "https://api.coinlore.net/api/ticker/?id="
_COINPAPRIKA_IDS = {
    "bitcoin": "btc-bitcoin",
    "ethereum": "eth-ethereum",
    "solana": "sol-solana",
    "ripple": "xrp-xrp",
    "dogecoin": "doge-dogecoin",
    "cardano": "ada-cardano",
    "binancecoin": "bnb-binance-coin",
    "tether": "usdt-tether",
}
_BINANCE_SYMBOLS = {
    "bitcoin": "BTCUSDT",
    "ethereum": "ETHUSDT",
    "solana": "SOLUSDT",
    "ripple": "XRPUSDT",
    "dogecoin": "DOGEUSDT",
    "cardano": "ADAUSDT",
    "binancecoin": "BNBUSDT",
}
_COINLORE_IDS = {
    "bitcoin": "90",
    "ethereum": "80",
    "solana": "48543",
    "ripple": "58",
    "dogecoin": "2",
    "cardano": "257",
    "binancecoin": "2710",
    "tether": "518",
}
_fx_cache: tuple[float, float] | None = None
_WORLD_BANK_API = "https://api.worldbank.org/v2/country/PH/indicator/{code}?format=json&per_page=5&mrnev=1"
_WORLD_BANK_INDICATORS = {
    "inflation": ("FP.CPI.TOTL.ZG", "inflation", "https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG?locations=PH"),
    "gdp": ("NY.GDP.MKTP.KD.ZG", "GDP growth", "https://data.worldbank.org/indicator/NY.GDP.MKTP.KD.ZG?locations=PH"),
    "unemployment": ("SL.UEM.TOTL.ZS", "unemployment", "https://data.worldbank.org/indicator/SL.UEM.TOTL.ZS?locations=PH"),
    "lending": ("FR.INR.LEND", "lending rate", "https://data.worldbank.org/indicator/FR.INR.LEND?locations=PH"),
}
_MACRO_TRIGGERS = (
    (re.compile(r"\b(?:inflation|cpi|consumer price)\b", re.I), "inflation"),
    (re.compile(r"\b(?:gdp|gross domestic|economic growth|economy)\b", re.I), "gdp"),
    (re.compile(r"\b(?:unemployment|jobless)\b", re.I), "unemployment"),
    (re.compile(r"\b(?:lending rate|bank lending)\b", re.I), "lending"),
)
_STATIC_REFERENCES = (
    (re.compile(r"\bsss\b", re.I), "SSS — official site", "https://www.sss.gov.ph/"),
    (re.compile(r"\bpag-?ibig\b", re.I), "Pag-IBIG Fund — official site", "https://www.pagibigfund.gov.ph/"),
    (re.compile(r"\bphilhealth\b", re.I), "PhilHealth — official site", "https://www.philhealth.gov.ph/"),
    (re.compile(r"\bbir\b|\bincome tax\b|\btax table\b", re.I), "BIR — official site", "https://www.bir.gov.ph/"),
    (re.compile(r"\b(?:bsp|bangko sentral|policy rate|interest rate|inflation)\b", re.I), "BSP — monetary policy & inflation", "https://www.bsp.gov.ph/"),
    (re.compile(r"\b(?:pse|philippine stock exchange|stock market)\b", re.I), "PSE — official site", "https://www.pse.com.ph/"),
    (re.compile(r"\b(?:doe|fuel price|gas price|oil price|petroleum)\b", re.I), "DOE — oil monitor", "https://www.doe.gov.ph/oil-monitor"),
    (re.compile(r"\b(?:psa|inflation|cpi|consumer price)\b", re.I), "PSA — inflation reports", "https://psa.gov.ph/statistics/survey/consumer-price-index"),
)
_LIVE_SOURCES = (
    ("coingecko.com", "CoinGecko — live crypto price", "https://www.coingecko.com/"),
    ("coinpaprika.com", "CoinPaprika — live crypto price", "https://coinpaprika.com/"),
    ("blockchain.info", "Blockchain.com — live Bitcoin price", "https://www.blockchain.com/explorer"),
    ("binance.com", "Binance — live crypto price", "https://www.binance.com/"),
    ("coinlore.com", "CoinLore — live crypto price", "https://www.coinlore.com/"),
    ("finance.yahoo.com", "Yahoo Finance — live market price", "https://finance.yahoo.com/"),
    ("open.er-api.com", "ExchangeRate-API — live FX rate", "https://www.exchangerate-api.com/"),
)
_macro_cache: dict[str, tuple[float, dict]] = {}
# alias -> (coingecko id, yahoo symbol, display name); longer aliases first.
_CRYPTO_ALIASES = {
    "bitcoin": ("bitcoin", "BTC-USD", "Bitcoin"),
    "btc": ("bitcoin", "BTC-USD", "Bitcoin"),
    "ethereum": ("ethereum", "ETH-USD", "Ethereum"),
    "ether": ("ethereum", "ETH-USD", "Ethereum"),
    "eth": ("ethereum", "ETH-USD", "Ethereum"),
    "solana": ("solana", "SOL-USD", "Solana"),
    "ripple": ("ripple", "XRP-USD", "XRP"),
    "xrp": ("ripple", "XRP-USD", "XRP"),
    "dogecoin": ("dogecoin", "DOGE-USD", "Dogecoin"),
    "doge": ("dogecoin", "DOGE-USD", "Dogecoin"),
    "cardano": ("cardano", "ADA-USD", "Cardano"),
    "binance coin": ("binancecoin", "BNB-USD", "BNB"),
    "bnb": ("binancecoin", "BNB-USD", "BNB"),
    "tether": ("tether", "USDT-USD", "Tether"),
    "usdt": ("tether", "USDT-USD", "Tether"),
}
# Short follow-ups to a previous live-lookup question ("yes check again").
_FOLLOWUP_CHECK_RE = re.compile(
    r"^(?:"
    r"(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|go ahead|do it|again|now|please|pls)[\s,!.]*)+"
    r"|(?:(?:yes|yeah|yep|yup|sure|ok|okay|please|pls)[\s,!.]*)*"
    r"(?:(?:can|could|would)\s+you\s+)?"
    r"(?:check|look|search|try|verify|fetch|retry|do)\b.{0,60}"
    r"|(?:how|what)\s+about\s+(?:now|today)\??"
    r")$",
    re.I,
)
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
        with _open_url(req, 6.0) as resp:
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


def resolve_query(message: str, history: list[dict] | None = None) -> str:
    """Pick the query to look up now.

    A short follow-up like "yes check again" has no keywords, but still refers
    to the last time-sensitive question in the conversation history. Reuse that
    earlier user question so the advisor actually checks again instead of
    pretending it did.
    """
    text = (message or "").strip()
    if not text:
        return ""
    if needs_web(text):
        return text
    if not _FOLLOWUP_CHECK_RE.match(text):
        return ""
    user_msgs: list[str] = []
    for turn in history or []:
        if not isinstance(turn, dict):
            continue
        role = str(turn.get("role") or "").strip().lower()
        content = turn.get("content")
        if content is None:
            content = turn.get("text")
        prev = " ".join(str(content or "").split())
        if role in ("user", "human") and prev:
            user_msgs.append(prev)
    for prev in reversed(user_msgs[-6:]):
        if needs_web(prev):
            return prev
    return ""


def _fetch_json(url: str, timeout: float = 6.0) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _UA,
            "Accept": "application/json",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with _open_url(req, timeout) as resp:
        return json.loads(resp.read(250_000).decode("utf-8", "replace"))


def _crypto_matches(query: str) -> list[tuple[str, str, str]]:
    low = (query or "").lower()
    found: list[tuple[str, str, str]] = []
    seen: set[str] = set()
    for alias, (cid, symbol, label) in _CRYPTO_ALIASES.items():
        if re.search(rf"\b{re.escape(alias)}\b", low) and cid not in seen:
            seen.add(cid)
            found.append((cid, symbol, label))
            if len(found) >= 3:
                break
    return found


def _fmt_change(change: float) -> str:
    return f"24h {change:+.2f}%"


def _crypto_entry(label: str, usd: object, php: object = None, chg: object = None) -> str:
    if not isinstance(usd, (int, float)):
        return ""
    bits = [f"{label} = ${float(usd):,.2f}"]
    if isinstance(php, (int, float)):
        bits.append(f"₱{float(php):,.2f}")
    if isinstance(chg, (int, float)):
        bits.append(_fmt_change(float(chg)))
    return "; ".join(bits)


def _num(value: object) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    if out != out or out in (float("inf"), float("-inf")):
        return None
    return out


def _usd_to_php() -> float | None:
    global _fx_cache
    now = time.time()
    if _fx_cache and now - _fx_cache[0] < 300:
        return _fx_cache[1]
    try:
        data = _fetch_json(f"{_FX_API}USD", timeout=5.0)
        rate = _num((data.get("rates") or {}).get("PHP"))
        if rate and rate > 0:
            _fx_cache = (now, rate)
            return rate
    except Exception as exc:
        logger.warning("web lookup fx-php failed: %s: %s", type(exc).__name__, exc)
    return None


def _crypto_line(query: str) -> str:
    """Exact live crypto prices; shared hosts get 429s, so try several public APIs."""
    matches = _crypto_matches(query)
    if not matches:
        return ""

    # 1) CoinGecko (one call for all coins, USD + PHP + 24h).
    ids = ",".join(m[0] for m in matches)
    try:
        data = _fetch_json(
            f"{_CRYPTO_API}?ids={urllib.parse.quote(ids, safe=',')}"
            "&vs_currencies=usd,php&include_24hr_change=true&include_last_updated_at=true",
            timeout=5.0,
        )
        parts = []
        for cid, _symbol, label in matches:
            row = data.get(cid) or {}
            line = _crypto_entry(label, row.get("usd"), row.get("php"), row.get("usd_24h_change"))
            if line:
                parts.append(line)
        if parts:
            return "CRYPTO PRICE (live, fetched just now; source: coingecko.com): " + " | ".join(parts)
        logger.warning("web lookup coingecko returned no usable rows for %s", ids)
    except Exception as exc:
        logger.warning("web lookup coingecko failed: %s: %s", type(exc).__name__, exc)

    # 2) CoinPaprika (Render's shared IP gets 429 from CoinGecko/Yahoo).
    try:
        parts = []
        for cid, _symbol, label in matches:
            pid = _COINPAPRIKA_IDS.get(cid)
            if not pid:
                continue
            data = _fetch_json(f"{_COINPAPRIKA_API}/{pid}?quotes=USD,PHP", timeout=5.0)
            quotes = data.get("quotes") or {}
            usd_q = quotes.get("USD") or {}
            php_q = quotes.get("PHP") or {}
            line = _crypto_entry(
                label, usd_q.get("price"), php_q.get("price"), usd_q.get("percent_change_24h")
            )
            if line:
                parts.append(line)
        if parts:
            return "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): " + " | ".join(parts)
    except Exception as exc:
        logger.warning("web lookup coinpaprika failed: %s: %s", type(exc).__name__, exc)

    # 3) Blockchain.info ticker (Bitcoin only; exact USD + PHP).
    if any(cid == "bitcoin" for cid, _s, _l in matches):
        try:
            data = _fetch_json(_BLOCKCHAIN_TICKER, timeout=5.0)
            usd = (data.get("USD") or {}).get("last")
            php = (data.get("PHP") or {}).get("last")
            line = _crypto_entry("Bitcoin", usd, php)
            if line:
                return "CRYPTO PRICE (live, fetched just now; source: blockchain.info): " + line
        except Exception as exc:
            logger.warning("web lookup blockchain failed: %s: %s", type(exc).__name__, exc)

    # 4) Binance 24h (USDT ~ USD; PHP converted with live FX).
    try:
        fx = _usd_to_php()
        parts = []
        for cid, _symbol, label in matches:
            bsym = _BINANCE_SYMBOLS.get(cid)
            if not bsym:
                continue
            data = _fetch_json(f"{_BINANCE_24H}{bsym}", timeout=5.0)
            price = _num(data.get("lastPrice"))
            chg = _num(data.get("priceChangePercent"))
            line = _crypto_entry(label, price, price * fx if price and fx else None, chg)
            if line:
                parts.append(line)
        if parts:
            return "CRYPTO PRICE (live, fetched just now; source: binance.com): " + " | ".join(parts)
    except Exception as exc:
        logger.warning("web lookup binance failed: %s: %s", type(exc).__name__, exc)

    # 5) CoinLore (USD + 24h; PHP converted with live FX).
    try:
        fx = _usd_to_php()
        parts = []
        for cid, _symbol, label in matches:
            lid = _COINLORE_IDS.get(cid)
            if not lid:
                continue
            data = _fetch_json(f"{_COINLORE_TICKER}{lid}", timeout=5.0)
            row = data[0] if isinstance(data, list) and data else {}
            price = _num(row.get("price_usd"))
            chg = _num(row.get("percent_change_24h"))
            line = _crypto_entry(label, price, price * fx if price and fx else None, chg)
            if line:
                parts.append(line)
        if parts:
            return "CRYPTO PRICE (live, fetched just now; source: coinlore.com): " + " | ".join(parts)
    except Exception as exc:
        logger.warning("web lookup coinlore failed: %s: %s", type(exc).__name__, exc)

    # 6) Yahoo Finance (spot price + previous close; PHP via PHP=X).
    fx_php: float | None = None
    try:
        fx_data = _fetch_json(f"{_YAHOO_CHART}PHP=X?range=1d&interval=1d", timeout=4.0)
        fx_meta = ((fx_data.get("chart") or {}).get("result") or [{}])[0].get("meta") or {}
        fx_rate = _num(fx_meta.get("regularMarketPrice"))
        if fx_rate and fx_rate > 0:
            fx_php = fx_rate
    except Exception as exc:
        logger.warning("web lookup yahoo fx failed: %s: %s", type(exc).__name__, exc)

    parts = []
    for _cid, symbol, label in matches:
        try:
            data = _fetch_json(f"{_YAHOO_CHART}{symbol}?range=1d&interval=1d", timeout=4.0)
            meta = ((data.get("chart") or {}).get("result") or [{}])[0].get("meta") or {}
            price = _num(meta.get("regularMarketPrice"))
            if not price:
                continue
            prev = _num(meta.get("chartPreviousClose") or meta.get("previousClose"))
            chg = (price - prev) / prev * 100.0 if price and prev else None
            line = _crypto_entry(label, price, price * fx_php if fx_php else None, chg)
            if line:
                parts.append(line)
        except Exception as exc:
            logger.warning("web lookup yahoo %s failed: %s: %s", symbol, type(exc).__name__, exc)
    if parts:
        return "CRYPTO PRICE (live, fetched just now; source: finance.yahoo.com): " + " | ".join(parts)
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
    with _open_url(req, timeout) as resp:
        return resp.read(700_000).decode("utf-8", "replace")


def _live_source(line: str) -> dict | None:
    low = (line or "")[:260].lower()
    for host, title, url in _LIVE_SOURCES:
        if host in low:
            return {"title": title, "url": url, "site": host}
    return None


def _macro_line(query: str) -> tuple[str, list[dict]]:
    """World Bank macro data for the Philippines (latest available year)."""
    keys = [key for rx, key in _MACRO_TRIGGERS if rx.search(query or "")]
    if not keys:
        return "", []
    parts: list[str] = []
    sources: list[dict] = []
    for key in keys[:3]:
        code, label, url = _WORLD_BANK_INDICATORS[key]
        cached = _macro_cache.get(code)
        row = cached[1] if cached and time.time() - cached[0] < 3600 else None
        if row is None:
            try:
                data = _fetch_json(_WORLD_BANK_API.format(code=code), timeout=6.0)
                rows = data[1] if isinstance(data, list) and len(data) > 1 else []
                row = rows[0] if rows and isinstance(rows[0], dict) else None
                if row and row.get("value") is not None:
                    _macro_cache[code] = (time.time(), row)
            except Exception as exc:
                logger.warning("web lookup worldbank %s failed: %s: %s", code, type(exc).__name__, exc)
                row = None
        if not row:
            continue
        value = _num(row.get("value"))
        year = str(row.get("date") or "")
        if value is None:
            continue
        parts.append(f"{label} {year}: {value:.2f}%")
        sources.append(
            {
                "title": f"World Bank — Philippines {label} ({year})",
                "url": url,
                "site": "data.worldbank.org",
            }
        )
    if not parts:
        return "", []
    return "PHILIPPINES MACRO (World Bank, latest available): " + "; ".join(parts), sources


def _item_link(block: str) -> str:
    m = _LINK_RE.search(block)
    if not m:
        return ""
    link = html.unescape(_CDATA_RE.sub(r"\1", m.group(1))).strip()
    if not link.startswith(("http://", "https://")):
        return ""
    # Bing RSS wraps publisher links in an apiclick redirect; unwrap when present.
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(link).query)
        target = (qs.get("url") or qs.get("u") or [""])[0]
        if target.startswith(("http://", "https://")):
            return target
    except Exception:
        pass
    return link


def _parse_items_bundle(body: str, max_results: int) -> tuple[list[str], list[dict]]:
    lines: list[str] = []
    sources: list[dict] = []
    for block in _ITEM_RE.findall(body or ""):
        title_m = _TITLE_RE.search(block)
        desc_m = _DESC_RE.search(block)
        title = _clean(title_m.group(1), 115) if title_m else ""
        desc = _clean(desc_m.group(1), 230) if desc_m else ""
        if not title or len(title) < 8:
            continue
        source = _source(block)
        display_title = title
        if source:
            for sep in (" - ", " | "):
                suffix = f"{sep}{source}"
                if display_title.endswith(suffix):
                    display_title = display_title[: -len(suffix)].rstrip()
                    break
        src = f" ({source})" if source else ""
        lines.append(f"- {display_title}{src}: {desc}" if desc else f"- {display_title}{src}")
        link = _item_link(block)
        if link:
            site = source or (urllib.parse.urlparse(link).netloc.replace("www.", ""))
            sources.append({"title": display_title, "url": link, "site": site})
        if len(lines) >= max_results:
            break
    return lines, sources


def _parse_items(body: str, max_results: int) -> list[str]:
    return _parse_items_bundle(body, max_results)[0]


def search_web_bundle(query: str, max_results: int = 4, max_chars: int = 1200) -> dict:
    """Live facts + news snippets + clickable sources for `query`."""
    text = (query or "").strip()
    q = urllib.parse.quote_plus(text[:200])
    if not q:
        return {"text": "", "sources": []}
    parts: list[str] = []
    sources: list[dict] = []

    def add_source(src: dict | None) -> None:
        if not src or not src.get("url"):
            return
        if any(s.get("url") == src["url"] for s in sources):
            return
        sources.append(src)

    fx = _fx_line(text)
    if fx:
        parts.append(fx)
        add_source(_live_source(fx))
    crypto = _crypto_line(text)
    if crypto:
        parts.append(crypto)
        add_source(_live_source(crypto))
    macro, macro_sources = _macro_line(text)
    if macro:
        parts.append(macro)
        for src in macro_sources:
            add_source(src)
    for rx, title, url in _STATIC_REFERENCES:
        if rx.search(text):
            add_source({"title": title, "url": url, "site": urllib.parse.urlparse(url).netloc.replace("www.", "")})
    # News first (fresh, dated, and bot-friendly); Google News as fallback.
    for label, base in (("Bing News", _BING_NEWS_RSS), ("Google News", _GOOGLE_NEWS_RSS)):
        try:
            body = _fetch_feed(base + q)
            lines, news_sources = _parse_items_bundle(body, max_results)
            if lines:
                parts.extend(lines)
                for src in news_sources:
                    add_source(src)
                break
            logger.info("web lookup %s returned no usable items for %r", label, text[:120])
        except Exception as exc:
            logger.warning("web lookup %s failed: %s: %s", label, type(exc).__name__, exc)
            continue
    return {"text": "\n".join(parts)[:max_chars], "sources": sources[:10]}


def search_web(query: str, max_results: int = 4, max_chars: int = 1200) -> str:
    """Return short web snippets for `query`, or "" if unavailable."""
    return search_web_bundle(query, max_results=max_results, max_chars=max_chars)["text"]


def _probe_url(label: str, url: str, timeout: float = 5.0) -> dict:
    started = time.perf_counter()
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _UA,
            "Accept": "application/json, application/rss+xml, application/xml;q=0.9, */*;q=0.5",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    try:
        with _open_url(req, timeout) as resp:
            body = resp.read(100_000)
            status = getattr(resp, "status", None)
        return {
            "source": label,
            "ok": bool(status is None or 200 <= int(status) < 300),
            "status": status,
            "bytes": len(body),
            "items": len(_ITEM_RE.findall(body.decode("utf-8", "replace"))),
            "ms": round((time.perf_counter() - started) * 1000),
        }
    except Exception as exc:
        return {
            "source": label,
            "ok": False,
            "error": f"{type(exc).__name__}: {str(exc)[:180]}",
            "ms": round((time.perf_counter() - started) * 1000),
        }


def probe() -> dict:
    """Diagnostic: try each fixed live-data source from this server."""
    targets = [
        ("coingecko", f"{_CRYPTO_API}?ids=bitcoin&vs_currencies=usd,php"),
        ("coinpaprika", f"{_COINPAPRIKA_API}/btc-bitcoin?quotes=USD,PHP"),
        ("blockchain", _BLOCKCHAIN_TICKER),
        ("binance", f"{_BINANCE_24H}BTCUSDT"),
        ("coinlore", f"{_COINLORE_TICKER}90"),
        ("yahoo", f"{_YAHOO_CHART}BTC-USD?range=1d&interval=1d"),
        ("fx", f"{_FX_API}USD"),
        ("bing_news", f"{_BING_NEWS_RSS}bitcoin"),
        ("google_news", f"{_GOOGLE_NEWS_RSS}bitcoin"),
        ("worldbank", _WORLD_BANK_API.format(code="FP.CPI.TOTL.ZG")),
    ]
    return {
        "ca": _CA_SOURCE,
        "proxy_configured": bool(urllib.request.getproxies()),
        "sources": [_probe_url(label, url) for label, url in targets],
    }
