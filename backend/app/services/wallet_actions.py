"""Wallet management from chat: clause splitting, parsing, execution.

One chat message can hold several wallet steps ("reset Gcash to 0 then make
the value 39.36 pesos. then set Gotyme to 1029.74"). `split_clauses` breaks a
message/segment into ordered single commands, `run_wallet_command` parses and
executes one command (carrying the wallet "in focus" so follow-ups like
"make the value 39.36" or "empty it" land on the wallet touched just before),
and the agent's wallet_action node loops clauses in order.

Parsing is local regex first (`parse_wallet_action`), with an LLM fallback
(`wallet_llm.extract_wallet_action`) for wording the patterns miss. Both
paths produce the same dict shape:
    action: "transfer" | "set_balance" | "empty" | "adjust" | "create" | "rename"
    amount / amount_stated, wallet_hint, to_wallet_hint, new_name,
    direction ("add"|"subtract"), wallet_type, verb, has_from
"""

from __future__ import annotations

import logging
import re
from typing import Any

from app.services import wallet_backend, wallet_llm
from app.services.wallet_backend import TYPE_KEYWORDS, WALLET_TYPES, match_wallet

logger = logging.getLogger("purch.wallet_actions")

# Money token: optional ₱ / php / p prefix, digits with commas and up to 2
# decimals, optional "k"/"thousand" suffix. Exposes `amt` and `mult` groups.
_AMT = r"(?:₱\s*|php\s*|p\s*)?(?P<amt>\d[\d,]*(?:\.\d{1,2})?)\s*(?P<mult>k|thousand)?\b"

_LEAD = (
    "all of the ", "all of my ", "all the ", "all my ", "all ",
    "the ", "my ", "a ", "an ", "this ", "that ",
)
_TRAIL = (" wallet", " account", " please")
_PRONOUNS = {"it", "that", "this", "value", "balance", "same"}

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

# Splitting --------------------------------------------------------------
_CLAUSE_VERB = (
    r"(?:set|reset|change|update|adjust|make|put|empty|clear|drain|zero|wipe|flush|"
    r"transfer|move|shift|lipat|ilipat|xfer|create|add|new|open|start|rename|"
    r"take|withdraw|remove|subtract|deduct|pull|top\s*up|deposit|increase|fund|load|send)"
)
_SENTENCE_SPLIT = re.compile(r"(?<!\d)\.(?=\s|$)|(?<=\d)\.(?=\s+[A-Za-z“\"'])|\n+|;+")
_COMMA_SPLIT = re.compile(r",\s+")
_THEN_SPLIT = re.compile(r"\b(?:and\s+)?then\b", re.I)
_AND_SPLIT = re.compile(rf"\band\s+(?:then\s+)?(?=(?:please\s+|pls\s+)?{_CLAUSE_VERB}\b)", re.I)
_FILLER_LEAD = re.compile(r"^(?:also|and|then|please|pls|paki|pwede(?:\s+po)?)\s+", re.I)
_BAD_HINT = re.compile(r"\b(?:then|and|but|please|pls|also)\b", re.I)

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


def split_clauses(message: str) -> list[str]:
    """Split a message into ordered single-command clauses.

    Keeps decimals ("39.36") and thousands commas ("1,029.74") intact.
    Splits on sentence periods, newlines, semicolons, comma+space, "then",
    and "and <command verb>". A trailing "and log ..." is NOT split here —
    that mixed case belongs to the decomposer, so a lone wallet clause with
    it fails parsing instead of swallowing the next request.
    """
    text = re.sub(r"\s+", " ", (message or "").strip())
    if not text:
        return []
    out: list[str] = []
    for sentence in _SENTENCE_SPLIT.split(text):
        for chunk in _COMMA_SPLIT.split(sentence):
            for piece in _THEN_SPLIT.split(chunk):
                for sub in _AND_SPLIT.split(piece):
                    s = sub.strip(" .,!?;:")
                    s = _FILLER_LEAD.sub("", s).strip()
                    if s:
                        out.append(s)
    return out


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


def _hint_ok(hint: str) -> bool:
    """A hint must be a single wallet reference, never several clauses."""
    return bool(hint) and len(hint) <= 40 and not _BAD_HINT.search(hint)


def _canon(hint: str, focus: str) -> str:
    """Resolve pronouns ("it", "that", "the value") to the wallet in focus."""
    clean = clean_hint(hint)
    if clean.lower() in _PRONOUNS:
        return clean_hint(focus) if focus else ""
    return clean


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


def looks_like_wallet_command(
    message: str, wallets: list[dict] | None = None, has_focus: bool = False
) -> bool:
    """Broad gate for the LLM fallback: an action word plus some wallet signal
    (or a pronoun/number follow-up while a wallet is in focus)."""
    low = (message or "").lower()
    if not any(w in low for w in _ACTION_WORDS):
        return False
    if any(s in low for s in _GENERIC_SIGNALS):
        return True
    if has_focus and re.search(r"\d|\b(?:it|that|zero)\b", low):
        return True
    for w in wallets or []:
        name = str(w.get("name") or "").lower()
        if name and name in low:
            return True
    for keywords in TYPE_KEYWORDS.values():
        if any(k in low for k in keywords):
            return True
    return False


def _result(
    action: str,
    amount: float,
    stated: bool,
    hint: str = "",
    *,
    to_hint: str = "",
    new_name: str = "",
    direction: str = "",
    wallet_type: str = "",
    verb: str = "",
    has_from: bool = False,
) -> dict[str, Any]:
    return {
        "action": action,
        "amount": amount,
        "amount_stated": stated,
        "wallet_hint": hint,
        "to_wallet_hint": to_hint,
        "new_name": new_name,
        "direction": direction,
        "wallet_type": wallet_type,
        "verb": verb,
        "has_from": has_from,
    }


def parse_wallet_action(
    message: str, wallets: list[dict] | None = None, focus: str = ""
) -> dict[str, Any] | None:
    """Parse ONE wallet command, or None when it isn't one (or is ambiguous)."""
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
        raw_src = m.group("src") if ("src" in m.groupdict() and m.group("src")) else ""
        if mode == "to_only":
            raw_src = ""
        src = _canon(raw_src, focus) if raw_src else ""
        dst = clean_hint(m.group("dst"))
        if not _hint_ok(dst) or (raw_src and not _hint_ok(src)):
            return None
        return _result(
            "transfer", amount, True, src,
            to_hint=dst, verb=verb, has_from=mode != "to_only" or bool(raw_src),
        )

    # ---- empty ------------------------------------------------------------
    m = _EMPTY_RE.match(text)
    if m:
        raw_src = m.group("src")
        src = _canon(raw_src, focus)
        if _hint_ok(src) and "budget" not in src.lower():
            return _result("empty", 0.0, False, src, verb=low.split()[0])
        if clean_hint(raw_src).lower() in _PRONOUNS and not focus:
            return None

    # ---- set balance ------------------------------------------------------
    m = _SET_TO_RE.match(text)
    if m:
        raw_src = m.group("src")
        src = _canon(raw_src, focus)
        verb = (m.group("verb") or "").lower()
        weak = verb in ("change", "make", "adjust", "put")
        if (
            _hint_ok(src)
            and "budget" not in src.lower()
            and (not weak or _has_wallet_word(low) or _resolves(src, wallets) or bool(focus))
        ):
            return _result("set_balance", _amount_from_match(m), True, src, verb=verb)
    m = _SET_ZERO_RE.match(text)
    if m:
        raw_src = m.group("src")
        src = _canon(raw_src, focus)
        verb = (m.group("verb") or "").lower()
        weak = verb in ("change", "make", "adjust")
        if (
            _hint_ok(src)
            and "budget" not in src.lower()
            and (not weak or _has_wallet_word(low) or _resolves(src, wallets) or bool(focus))
        ):
            return _result("set_balance", 0.0, True, src, verb=verb)
    for pattern in (_BAL_IS_RE, _IS_NOW_RE):
        m = pattern.match(text)
        if not m:
            continue
        src = _canon(m.group("src"), focus)
        if _hint_ok(src) and "budget" not in src.lower():
            return _result("set_balance", _amount_from_match(m), True, src, verb="set")

    # ---- add to / top up --------------------------------------------------
    for pattern in (_ADD_RE, _TOPUP_RE):
        m = pattern.match(text)
        if not m:
            continue
        src = _canon(m.group("src"), focus)
        amount = _amount_from_match(m)
        if _hint_ok(src) and amount > 0 and "budget" not in src.lower():
            return _result(
                "adjust", amount, True, src,
                direction="add", verb=(m.group("verb") or "").lower(),
            )

    # ---- take out ---------------------------------------------------------
    m = _SUB_RE.match(text)
    if m:
        src = _canon(m.group("src"), focus)
        amount = _amount_from_match(m)
        if _hint_ok(src) and amount > 0 and "budget" not in src.lower():
            return _result(
                "adjust", amount, True, src,
                direction="subtract", verb=(m.group("verb") or "").lower(),
            )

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
        if _hint_ok(name) and not re.fullmatch(r"[\d,.\s]+", name):
            return _result(
                "create", start, start > 0, new_name=name,
                wallet_type=infer_wallet_type(name),
                verb=(m.group("verb") or "").lower(),
            )

    # ---- rename -----------------------------------------------------------
    m = _RENAME_RE.match(text)
    if m:
        src = _canon(m.group("src"), focus)
        new = clean_hint(m.group("new"))
        if _hint_ok(src) and _hint_ok(new):
            return _result("rename", 0.0, False, src, new_name=new, verb="rename")

    return None


def from_llm(data: dict[str, Any], focus: str = "") -> dict[str, Any] | None:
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
    hint = clean_hint(str(data.get("wallet_hint") or ""))
    if action != "create":
        canonical = _canon(hint, focus)
        hint = canonical or hint
    return {
        "action": action,
        "amount": amount,
        "amount_stated": bool(data.get("amount_stated")) and amount > 0,
        "wallet_hint": hint[:60],
        "to_wallet_hint": clean_hint(str(data.get("to_wallet_hint") or ""))[:60],
        "new_name": str(data.get("new_name") or "").strip()[:40],
        "direction": direction,
        "wallet_type": wtype,
        "verb": "transfer" if action == "transfer" else action,
        "has_from": bool(hint) if action == "transfer" else False,
    }


def run_wallet_command(user_id: str, prompt: str, focus: str = "") -> tuple[str, bool, str]:
    """Parse + execute ONE wallet command.

    Returns (reply, changed, touched_wallet_name). `focus` is the wallet the
    previous clause touched; it resolves pronoun/follow-up wording. Empty
    reply means "not a wallet command" (nothing done).
    """
    if not wallet_backend.available():
        return "", False, ""
    wallets = wallet_backend.list_wallets(user_id)

    parsed = parse_wallet_action(prompt, wallets, focus=focus)
    if parsed is None:
        if not looks_like_wallet_command(prompt, wallets, has_focus=bool(focus)):
            return "", False, ""
        try:
            llm = wallet_llm.extract_wallet_action(prompt, wallets, focus_hint=focus)
        except Exception:
            logger.exception("wallet action extraction failed")
            llm = {}
        if not llm.get("is_wallet_action"):
            return "", False, ""
        parsed = from_llm(llm, focus=focus)
        if parsed is None:
            return "", False, ""

    action = str(parsed.get("action") or "")
    amount = float(parsed.get("amount") or 0.0)
    money = wallet_backend.money
    names = ", ".join(str(w["name"]) for w in wallets)

    def resolve(hint: object, use_focus: bool = True) -> dict | None:
        clean = _canon(str(hint or ""), focus)
        if not clean and use_focus and focus:
            # Follow-up wording the LLM left unnamed ("make the value 39.36")
            # lands on the wallet the previous clause touched.
            clean = clean_hint(focus)
        if not clean or not wallets:
            return None
        return wallet_backend.match_wallet(wallets, clean)

    def no_wallets() -> str:
        return "No wallets yet. Make one: “create a wallet called Cash with 500”."

    def unknown(hint: object) -> str:
        clean = _canon(str(hint or ""), focus) or clean_hint(str(hint or ""))
        return f"Couldn't match “{clean}” to a wallet. Yours: {names}."

    def set_balance(target: dict, new_balance: float) -> None:
        wallet_backend.update_wallet(
            user_id,
            int(target["id"]),
            str(target["name"]),
            str(target.get("wallet_type") or "Other"),
            float(new_balance),
            str(target.get("note") or ""),
            str(target.get("color") or ""),
        )

    # ---- create: no existing wallet needed --------------------------------
    if action == "create":
        name = clean_hint(str(parsed.get("new_name") or parsed.get("wallet_hint") or ""))[:40].strip()
        if not name or re.fullmatch(r"[\d,.\s]+", name):
            return "Name the wallet. Try “create a wallet called BDO with 5000”.", False, ""
        wtype = str(parsed.get("wallet_type") or "")
        if wtype not in WALLET_TYPES:
            wtype = infer_wallet_type(name)
        try:
            wid = wallet_backend.create_wallet(user_id, name, wtype, max(amount, 0.0), "")
        except ValueError as e:
            return str(e), False, ""
        except Exception:
            logger.exception("chat wallet create failed")
            return "Couldn't create that wallet. Try again.", False, ""
        created = wallet_backend.get_wallet(user_id, wid)
        balance = float(created["balance"]) if created else 0.0
        return f"Created wallet “{name}” ({wtype}). Balance ₱{money(balance)}.", True, name

    # Everything else needs at least one existing wallet.
    if not wallets:
        return no_wallets(), False, ""

    # ---- rename -----------------------------------------------------------
    if action == "rename":
        src = resolve(parsed.get("wallet_hint"))
        new_name = clean_hint(str(parsed.get("new_name") or ""))[:40].strip()
        if src is None:
            return f"No wallet to rename there. Yours: {names}.", False, ""
        if not new_name or re.fullmatch(r"[\d,.\s]+", new_name):
            return f"Rename “{src['name']}” to what? Try “rename {src['name']} to Baon”.", False, ""
        if new_name.lower() == str(src["name"]).lower():
            return f"Already named “{src['name']}”.", False, str(src["name"])
        try:
            wallet_backend.update_wallet(
                user_id,
                int(src["id"]),
                new_name,
                str(src["wallet_type"]),
                float(src["balance"]),
                str(src.get("note") or ""),
                str(src.get("color") or ""),
            )
        except ValueError as e:
            return str(e), False, ""
        except Exception:
            logger.exception("chat wallet rename failed")
            return "Couldn't rename that wallet. Try again.", False, ""
        return f"Renamed “{src['name']}” to “{new_name}”.", True, new_name

    # ---- set balance ------------------------------------------------------
    if action == "set_balance":
        target = resolve(parsed.get("wallet_hint"))
        if target is None:
            return unknown(parsed.get("wallet_hint")), False, ""
        if not parsed.get("amount_stated"):
            return f"What amount for {target['name']}?", False, str(target["name"])
        if amount < 0:
            return "Balance can't be negative. Use a Debt wallet for what you owe.", False, str(target["name"])
        old = float(target["balance"])
        if abs(amount - old) < 0.005:
            return f"{target['name']} already ₱{money(old)}. No change.", False, str(target["name"])
        try:
            set_balance(target, amount)
        except Exception:
            logger.exception("chat wallet set balance failed")
            return "Couldn't update that wallet. Try again.", False, ""
        return f"{target['name']} set to ₱{money(amount)}. Was ₱{money(old)}.", True, str(target["name"])

    # ---- empty ------------------------------------------------------------
    if action == "empty":
        target = resolve(parsed.get("wallet_hint"))
        if target is None:
            return unknown(parsed.get("wallet_hint")), False, ""
        old = float(target["balance"])
        if abs(old) < 0.005:
            return f"{target['name']} already empty (₱0.00).", False, str(target["name"])
        try:
            set_balance(target, 0.0)
        except Exception:
            logger.exception("chat wallet empty failed")
            return "Couldn't empty that wallet. Try again.", False, ""
        return f"Emptied {target['name']}. Now ₱0.00. Was ₱{money(old)}.", True, str(target["name"])

    # ---- add / take an amount --------------------------------------------
    if action == "adjust":
        target = resolve(parsed.get("wallet_hint"))
        if target is None:
            return unknown(parsed.get("wallet_hint")), False, ""
        direction = "subtract" if parsed.get("direction") == "subtract" else "add"
        if not parsed.get("amount_stated") or amount <= 0:
            if direction == "subtract":
                return f"How much to take from {target['name']}?", False, str(target["name"])
            return f"How much to add to {target['name']}?", False, str(target["name"])
        old = float(target["balance"])
        if direction == "subtract":
            if amount > old + 0.005:
                return (
                    f"“{target['name']}” only has ₱{money(old)}. "
                    f"Can't take ₱{money(amount)} out."
                ), False, str(target["name"])
            new_balance = round(old - amount, 2)
        else:
            new_balance = round(old + amount, 2)
        try:
            set_balance(target, new_balance)
        except Exception:
            logger.exception("chat wallet adjust failed")
            return "Couldn't update that wallet. Try again.", False, ""
        if direction == "subtract":
            return f"Took ₱{money(amount)} from {target['name']}. Now ₱{money(new_balance)}.", True, str(target["name"])
        return f"Added ₱{money(amount)} to {target['name']}. Now ₱{money(new_balance)}.", True, str(target["name"])

    # ---- transfer ---------------------------------------------------------
    if action == "transfer":
        verb = str(parsed.get("verb") or "transfer").lower()
        has_from = bool(parsed.get("has_from"))
        # "send 500 to Maria / to gcash" without a source is a payment, not a
        # wallet-to-wallet transfer — let the normal transaction flow log it.
        if verb == "send" and not has_from:
            return "", False, ""
        src_hint = str(parsed.get("wallet_hint") or "")
        dst_hint = str(parsed.get("to_wallet_hint") or "")
        src = resolve(src_hint)
        dst = resolve(dst_hint, use_focus=False)
        if src is None and src_hint and dst is not None:
            return unknown(src_hint), False, ""
        if dst is None and dst_hint and (src_hint or verb != "send"):
            return unknown(dst_hint), False, ""
        if src is None:
            return f"From which wallet? Yours: {names}.", False, ""
        if dst is None:
            return f"To which wallet? Yours: {names}.", False, ""
        if not parsed.get("amount_stated") or amount <= 0:
            return f"How much to move from {src['name']} to {dst['name']}?", False, str(src["name"])
        try:
            updated_src, updated_dst = wallet_backend.transfer(
                user_id, int(src["id"]), int(dst["id"]), amount
            )
        except ValueError as e:
            return str(e), False, str(src["name"])
        except Exception:
            logger.exception("chat wallet transfer failed")
            return "Couldn't move that money. Try again.", False, ""
        return (
            f"Moved ₱{money(amount)} from {src['name']} to {dst['name']}. "
            f"{updated_src['name']}: ₱{money(updated_src['balance'])}. "
            f"{updated_dst['name']}: ₱{money(updated_dst['balance'])}."
        ), True, str(dst["name"])

    return "", False, ""
