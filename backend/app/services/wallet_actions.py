"""Local (LLM-free) parsing of wallet management requests in chat.

Handles the common ways people ask to manage their wallets:
  * transfer money between two wallets   ("transfer 500 from gcash to bdo")
  * set a wallet's balance               ("set gcash balance to 2500")
  * empty a wallet                       ("empty my gcash")
  * add / take an amount                 ("add 500 to savings", "take 200 out of cash")
  * create a wallet                      ("create a wallet called BDO with 5000")
  * rename a wallet                      ("rename gcash to GCash")

When the local patterns don't understand the wording, `chat.py` asks
`wallet_llm.extract_wallet_action` for structured fields and feeds them
through `from_llm` so both paths produce the same dict shape:

    {
      "action": "transfer" | "set_balance" | "empty" | "adjust"
                | "create" | "rename",
      "amount": float,            # 0.0 when not stated
      "amount_stated": bool,
      "wallet_hint": str,         # source / target wallet nickname or type
      "to_wallet_hint": str,      # destination wallet (transfer only)
      "new_name": str,            # new nickname (create / rename)
      "direction": "add" | "subtract" | "",   # adjust only
      "wallet_type": str,         # create only; "" when unknown
      "verb": str,                # the command word the user used
      "has_from": bool,           # transfer only: did they name a source?
    }
"""

from __future__ import annotations

import re
from typing import Any

from app.services.wallet_backend import TYPE_KEYWORDS, WALLET_TYPES, match_wallet

# Money token: optional ₱ / php / p prefix, digits with commas and up to 2
# decimals, optional "k"/"thousand" suffix. Exposes `amt` and `mult` groups.
_AMT = r"(?:₱\s*|php\s*|p\s*)?(?P<amt>\d[\d,]*(?:\.\d{1,2})?)\s*(?P<mult>k|thousand)?\b"

_LEAD = ("all of the ", "all of my ", "all the ", "all my ", "all ", "the ", "my ", "a ", "an ")
_TRAIL = (" wallet", " account", " please")

_EMPTY_VERBS = r"(?:empty|clear|drain|zero|wipe|flush)"
_XFER_VERB = r"(?P<verb>transfer|move|send|shift|lipat|ilipat|xfer)"

_XFER_FROM_TO = re.compile(
    rf"^{_XFER_VERB}\s+(?:over\s+)?{_AMT}\s*(?:pesos?|php)?\s+from\s+(?P<src>.+?)\s+to\s+(?P<dst>.+?)$",
    re.I,
)
_XFER_TO_FROM = re.compile(
    rf"^{_XFER_VERB}\s+(?:over\s+)?{_AMT}\s*(?:pesos?|php)?\s+to\s+(?P<dst>.+?)\s+from\s+(?P<src>.+?)$",
    re.I,
)
_XFER_SRC_TO = re.compile(
    rf"^{_XFER_VERB}\s+(?:over\s+)?{_AMT}\s*(?:pesos?|php)?\s+(?P<src>.+?)\s+to\s+(?P<dst>.+?)$",
    re.I,
)
_XFER_TO_ONLY = re.compile(
    rf"^{_XFER_VERB}\s+(?:over\s+)?{_AMT}\s*(?:pesos?|php)?\s+to\s+(?P<dst>.+?)$",
    re.I,
)

_EMPTY_RE = re.compile(
    rf"^{_EMPTY_VERBS}\s+(?:out\s+)?(?:all\s+(?:of\s+)?)?(?P<src>.+?)(?:\s+to\s+(?:zero|0))?$",
    re.I,
)

_SET_TO_RE = re.compile(
    r"^(?P<verb>set|change|update|adjust|reset|make|put)\s+(?:the\s+|my\s+)?(?P<src>.+?)\s+"
    r"(?:wallet\s+)?(?:balance\s+|amount\s+|total\s+)?(?:to|at|=)\s*"
    + _AMT
    + r"\s*(?:pesos?|php)?$",
    re.I,
)
_SET_ZERO_RE = re.compile(
    r"^(?P<verb>set|change|update|adjust|reset|make)\s+(?:the\s+|my\s+)?(?P<src>.+?)\s+"
    r"(?:wallet\s+)?(?:balance\s+|amount\s+|total\s+)?to\s+zero$",
    re.I,
)
_BAL_IS_RE = re.compile(
    r"^(?:the\s+|my\s+)?(?P<src>[A-Za-z0-9][A-Za-z0-9 '\-]*?)\s+(?:wallet\s+)?balance\s+"
    r"(?:is|should\s+be|now\s+is|now|=|:)\s+(?:now\s+)?"
    + _AMT
    + r"\s*(?:pesos?|php)?$",
    re.I,
)
_IS_NOW_RE = re.compile(
    r"^(?:the\s+|my\s+)?(?P<src>[A-Za-z0-9][A-Za-z0-9 '\-]*?)\s+(?:wallet\s+)?"
    r"(?:is\s+now|now|is\s+at|has)\s+"
    + _AMT
    + r"\s*(?:pesos?|php)?$",
    re.I,
)

_ADD_RE = re.compile(
    r"^(?P<verb>add|put|deposit|top\s*up|load|increase|fund)\s+"
    + _AMT
    + r"\s*(?:pesos?|php)?\s+(?:to|into|in|on|onto)\s+(?P<src>.+?)$",
    re.I,
)
_TOPUP_RE = re.compile(
    r"^(?P<verb>top\s*up|load|fund)\s+(?:the\s+|my\s+)?(?P<src>.+?)\s+(?:by|with)\s+"
    + _AMT
    + r"\s*(?:pesos?|php)?$",
    re.I,
)
_SUB_RE = re.compile(
    r"^(?P<verb>take|withdraw|remove|subtract|deduct|pull)\s+(?:out\s+)?"
    + _AMT
    + r"\s*(?:pesos?|php)?\s+(?:out\s+of|out|from|off)\s+(?:the\s+|my\s+)?(?P<src>.+?)$",
    re.I,
)

_CREATE_RE = re.compile(
    r"^(?P<verb>create|add|make|open|new|set\s+up|start)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?"
    r"(?:wallet|account)\s*(?:called|named|for|as|:)?\s*(?P<rest>.+?)$",
    re.I,
)
_CREATE_WITH_RE = re.compile(
    r"^(?P<name>.+?)\s+(?:with|starting(?:\s+(?:at|with))?|balance(?:\s+of)?|containing|worth)\s+"
    + _AMT
    + r"\s*(?:pesos?|php)?$",
    re.I,
)
_CREATE_TRAIL_RE = re.compile(
    r"^(?P<name>.+?)\s+" + _AMT + r"\s*(?:pesos?|php)?$",
    re.I,
)

_RENAME_RE = re.compile(
    r"^rename\s+(?:the\s+|my\s+)?(?P<src>.+?)(?:\s+wallet)?\s+to\s+(?P<new>.+?)$",
    re.I,
)

_ACTION_WORDS = (
    "transfer", "move", "send", "shift", "lipat", "ilipat", "xfer",
    "empty", "clear", "drain", "zero", "wipe", "flush",
    "set", "change", "update", "adjust", "reset", "make", "put",
    "create", "add", "new", "open", "start", "rename",
    "take", "withdraw", "remove", "subtract", "deduct", "pull",
    "top up", "topup", "deposit", "increase", "fund", "load",
)
_GENERIC_SIGNALS = ("wallet", "wallets", "account", "accounts", "balance", "funds")


def parse_amount(raw: str) -> float:
    """Parse a money string like '1,500', '2.5k', '₱300' into a float."""
    s = (raw or "").strip().lower().replace(",", "")
    s = s.replace("₱", "").replace("php", "").strip()
    mult = 1.0
    if s.endswith("thousand"):
        mult, s = 1000.0, s[: -len("thousand")].strip()
    elif s.endswith("k"):
        mult, s = 1000.0, s[:-1].strip()
    try:
        return round(float(s) * mult, 2)
    except ValueError:
        return 0.0


def _amount_from_match(m: re.Match[str]) -> float:
    raw = m.group("amt") or ""
    mult = (m.groupdict().get("mult") or "").lower()
    if mult in ("k", "thousand"):
        raw = raw + "k"
    return parse_amount(raw)


def _normalize(message: str) -> str:
    s = re.sub(r"\s+", " ", (message or "").strip())
    s = s.strip(" .!?;")
    s = re.sub(r"^(?:please|pls|paki|pwede(?:\s+po)?)\s+", "", s, flags=re.I)
    s = re.sub(r"\s+(?:please|pls|po)$", "", s, flags=re.I)
    return s


def clean_hint(raw: str) -> str:
    """Trim articles and generic 'wallet/account/balance' words off a hint."""
    s = re.sub(r"[“”\"']", "", str(raw or ""))
    s = re.sub(r"\s+", " ", s).strip(" .,!?;:")
    changed = True
    while changed and s:
        changed = False
        low = s.lower()
        for p in _LEAD:
            if low.startswith(p):
                s = s[len(p):].strip()
                changed = True
                break
        low = s.lower()
        for p in _TRAIL:
            if low.endswith(p):
                s = s[: -len(p)].strip()
                changed = True
                break
    return s[:40]


def infer_wallet_type(name: str) -> str:
    """Cheap type guess for a brand-new wallet nickname (word-boundary aware
    so 'GCash' doesn't match the 'cash' keyword inside it)."""
    low = (name or "").lower()
    for wtype, keywords in TYPE_KEYWORDS.items():
        if wtype == "Other":
            continue
        for keyword in keywords:
            if re.search(rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])", low):
                return wtype
    return "Other"


def _resolves(hint: str, wallets: list[dict]) -> bool:
    return bool(clean_hint(hint)) and match_wallet(wallets or [], clean_hint(hint)) is not None


def _has_wallet_word(text: str) -> bool:
    low = text.lower()
    return any(word in low.split() for word in ("wallet", "wallets", "account", "accounts", "balance", "funds"))


def looks_like_wallet_command(message: str, wallets: list[dict] | None = None) -> bool:
    """Broad gate for the LLM fallback: an action word plus some wallet signal."""
    low = (message or "").lower()
    if not any(w in low for w in _ACTION_WORDS):
        return False
    if any(s in low for s in _GENERIC_SIGNALS):
        return True
    for w in wallets or []:
        name = str(w.get("name") or "").lower()
        if name and name in low:
            return True
    for keywords in TYPE_KEYWORDS.values():
        if any(k in low for k in keywords):
            return True
    return False


def parse_wallet_action(message: str, wallets: list[dict] | None = None) -> dict[str, Any] | None:
    """Parse a wallet management request, or None when it isn't one."""
    wallets = wallets or []
    text = _normalize(message)
    if not text:
        return None
    low = text.lower()

    # ---- transfer ---------------------------------------------------------
    for pattern, mode in (
        (_XFER_FROM_TO, "from_to"),
        (_XFER_TO_FROM, "to_from"),
        (_XFER_SRC_TO, "src_to"),
        (_XFER_TO_ONLY, "to_only"),
    ):
        m = pattern.match(text)
        if not m:
            continue
        amount = _amount_from_match(m)
        verb = (m.group("verb") or "").lower()
        src = clean_hint(m.group("src")) if "src" in m.groupdict() and m.group("src") else ""
        dst = clean_hint(m.group("dst"))
        if mode == "to_only" and src:
            src = ""
        return {
            "action": "transfer",
            "amount": amount,
            "amount_stated": True,
            "wallet_hint": src,
            "to_wallet_hint": dst,
            "new_name": "",
            "direction": "",
            "wallet_type": "",
            "verb": verb,
            "has_from": mode != "to_only",
        }

    # ---- empty ------------------------------------------------------------
    m = _EMPTY_RE.match(text)
    if m:
        src = clean_hint(m.group("src"))
        if src and "budget" not in src.lower():
            return {
                "action": "empty",
                "amount": 0.0,
                "amount_stated": False,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "",
                "wallet_type": "",
                "verb": low.split()[0],
                "has_from": False,
            }

    # ---- set balance ------------------------------------------------------
    m = _SET_TO_RE.match(text)
    if m:
        src = clean_hint(m.group("src"))
        verb = (m.group("verb") or "").lower()
        weak = verb in ("change", "make", "adjust", "put")
        if src and "budget" not in src.lower() and (
            not weak or _has_wallet_word(low) or _resolves(src, wallets)
        ):
            return {
                "action": "set_balance",
                "amount": _amount_from_match(m),
                "amount_stated": True,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "",
                "wallet_type": "",
                "verb": verb,
                "has_from": False,
            }
    m = _SET_ZERO_RE.match(text)
    if m:
        src = clean_hint(m.group("src"))
        verb = (m.group("verb") or "").lower()
        weak = verb in ("change", "make", "adjust")
        if src and "budget" not in src.lower() and (
            not weak or _has_wallet_word(low) or _resolves(src, wallets)
        ):
            return {
                "action": "set_balance",
                "amount": 0.0,
                "amount_stated": True,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "",
                "wallet_type": "",
                "verb": verb,
                "has_from": False,
            }
    for pattern in (_BAL_IS_RE, _IS_NOW_RE):
        m = pattern.match(text)
        if not m:
            continue
        src = clean_hint(m.group("src"))
        if src and "budget" not in src.lower():
            return {
                "action": "set_balance",
                "amount": _amount_from_match(m),
                "amount_stated": True,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "",
                "wallet_type": "",
                "verb": "set",
                "has_from": False,
            }

    # ---- add to / top up --------------------------------------------------
    for pattern in (_ADD_RE, _TOPUP_RE):
        m = pattern.match(text)
        if not m:
            continue
        src = clean_hint(m.group("src"))
        amount = _amount_from_match(m)
        if src and amount > 0 and "budget" not in src.lower():
            return {
                "action": "adjust",
                "amount": amount,
                "amount_stated": True,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "add",
                "wallet_type": "",
                "verb": (m.group("verb") or "").lower(),
                "has_from": False,
            }

    # ---- take out ---------------------------------------------------------
    m = _SUB_RE.match(text)
    if m:
        src = clean_hint(m.group("src"))
        amount = _amount_from_match(m)
        if src and amount > 0 and "budget" not in src.lower():
            return {
                "action": "adjust",
                "amount": amount,
                "amount_stated": True,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": "",
                "direction": "subtract",
                "wallet_type": "",
                "verb": (m.group("verb") or "").lower(),
                "has_from": False,
            }

    # ---- create -----------------------------------------------------------
    m = _CREATE_RE.match(text)
    if m:
        rest = m.group("rest").strip()
        name = rest
        start = 0.0
        with_m = _CREATE_WITH_RE.match(rest)
        if with_m:
            name = with_m.group("name")
            start = _amount_from_match(with_m)
        elif not re.fullmatch(r"[\d,.\s₱k]+", rest, re.I):
            trail = _CREATE_TRAIL_RE.match(rest)
            if trail:
                name = trail.group("name")
                start = _amount_from_match(trail)
        name = clean_hint(name)
        if name and not re.fullmatch(r"[\d,.\s]+", name):
            return {
                "action": "create",
                "amount": start,
                "amount_stated": start > 0,
                "wallet_hint": "",
                "to_wallet_hint": "",
                "new_name": name,
                "direction": "",
                "wallet_type": infer_wallet_type(name),
                "verb": (m.group("verb") or "").lower(),
                "has_from": False,
            }

    # ---- rename -----------------------------------------------------------
    m = _RENAME_RE.match(text)
    if m:
        src = clean_hint(m.group("src"))
        new = clean_hint(m.group("new"))
        if src and new:
            return {
                "action": "rename",
                "amount": 0.0,
                "amount_stated": False,
                "wallet_hint": src,
                "to_wallet_hint": "",
                "new_name": new,
                "direction": "",
                "wallet_type": "",
                "verb": "rename",
                "has_from": False,
            }

    return None


def from_llm(data: dict[str, Any]) -> dict[str, Any] | None:
    """Normalize the LLM tool output into the same dict shape as the parser."""
    action = str(data.get("action") or "none").strip().lower()
    if action not in ("transfer", "set_balance", "empty", "adjust", "create", "rename"):
        return None
    try:
        amount = round(max(float(data.get("amount") or 0.0), 0.0), 2)
    except (TypeError, ValueError):
        amount = 0.0
    direction = str(data.get("adjust_direction") or "").strip().lower()
    if direction not in ("add", "subtract"):
        direction = ""
    wtype = str(data.get("wallet_type") or "").strip()
    if wtype not in WALLET_TYPES:
        wtype = ""
    return {
        "action": action,
        "amount": amount,
        "amount_stated": bool(data.get("amount_stated")) and amount > 0,
        "wallet_hint": str(data.get("wallet_hint") or "").strip()[:60],
        "to_wallet_hint": str(data.get("to_wallet_hint") or "").strip()[:60],
        "new_name": str(data.get("new_name") or "").strip()[:40],
        "direction": direction,
        "wallet_type": wtype,
        "verb": "transfer" if action == "transfer" else action,
        "has_from": bool(str(data.get("wallet_hint") or "").strip()) if action == "transfer" else False,
    }
