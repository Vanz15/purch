"""Local fast-path router: recognises common single-intent messages without
spending an LLM call on the multi-action decomposer.

Why: every chat message used to cost two sequential LLM calls (decompose →
handler extractor/advisor). Most messages are one obvious intent, so we route
them directly here and only fall back to the LLM decomposer when unsure
(multi-clause messages, unusual wording, questions we don't recognise).

Conservative by design: anything ambiguous returns None → normal decompose.
"""

from __future__ import annotations

import re

from app.services.wallet_actions import parse_wallet_action

_GREETING_RE = re.compile(
    r"^(?:hi+|hello+|hey+|yo+|sup|howdy|good\s+(?:morning|afternoon|evening)|"
    r"kamusta|musta|kumusta|thanks|thank\s+you|salamat|ok(?:ay)?|nice|cool)"
    r"(?:[\s,!.]*(?:there|po|vanz|purch|advisor|buddy))*[\s!.,?]*$",
    re.I,
)

_ADVICE_RE = re.compile(
    r"\b(?:should\s+(?:i|we)|do\s+you\s+think|what\s+do\s+you\s+think|is\s+it\s+worth|"
    r"worth\s+it|can\s+(?:i|we)\s+afford|afford\s+(?:it|this|that|a|an)\b|"
    r"help\s+me\s+decide|any\s+advice|is\s+this\s+a\s+good\s+(?:buy|idea)|"
    r"ok\s+ba|sulit\s+ba|how\s+(?:do|can)\s+i\s+save)\b",
    re.I,
)

_MULTI_RE = re.compile(
    r"[;\n]|\bthen\b|\band\b|,\s*(?:log|set|add|reset|empty|clear|transfer|move|"
    r"delete|change|update|remove|create|rename|make|put|take|spend)\b",
    re.I,
)
# A question with "and" ("Explain X and would you recommend it?") should stay
# one advice call; only mixed app commands need the decompose splitter.
_QUESTION_START_RE = re.compile(
    r"^(?:what|why|how|is|are|does|do|did|explain|tell\s+me|which|when|where|who|would|should|could|can)\b",
    re.I,
)
_APP_COMMAND_RE = re.compile(
    r"\b(?:log|set|add|reset|empty|clear|transfer|move|delete|change|update|remove|"
    r"create|rename|make|put|take|record|edit)\b",
    re.I,
)

_BUDGET_SET_RE = re.compile(
    r"^(?:set|change|make|put)\s+(?:my\s+|the\s+)?([a-z][a-z &/-]{1,24}?)\s+budget\s+to\s+"
    r"(?:₱|php\s*|p\s*)?(\d[\d,]*(?:\.\d{1,2})?)$",
    re.I,
)
_BUDGET_DELETE_RE = re.compile(
    r"^delete\s+(?:my\s+|the\s+)?([a-z][a-z &/-]{1,24}?)\s+budget$", re.I
)
_BUDGET_ZERO_RE = re.compile(
    r"^(?:remove|clear|zero(?:\s+out)?|reset)\s+(?:my\s+|the\s+)?([a-z][a-z &/-]{1,24}?)\s+budget$",
    re.I,
)

_QUERY_RE = re.compile(
    r"^(?:"
    r"how\s+much\s+(?:did|have|do)\s+i\b|"
    r"how\s+much\s+(?:is\s+)?(?:left|remaining|spent)\b|"
    r"how\s+many\s+(?:transactions|purchases|expenses|entries)\b|"
    r"how\s+many\s+times\s+did\s+i\b|"
    r"what\s+did\s+i\s+spend|what\s+have\s+i\s+spent|"
    r"show\s+(?:me\s+)?(?:my\s+)?(?:spending|expenses|transactions|budgets?|wallets?)|"
    r"list\s+(?:my\s+)?(?:spending|expenses|transactions|budgets?|wallets?)|"
    r"what\s+are\s+my\s+categories"
    r")",
    re.I,
)

# General money questions ("what is inflation?", "why is my budget short?").
# Requests ("can you transfer...") and multi-clause messages are left to the
# wallet parser / LLM decomposer so commands still execute.
_QUESTION_RE = re.compile(
    r"^(?:what|why|how|is|are|does|do|did|explain|tell\s+me|which|when|where|who)\b",
    re.I,
)

_LOG_RE = re.compile(
    r"^(?:please\s+)?(?:log\s+|spent\s+|bought\s+|paid\s+|ordered\s+)?"
    r"(?P<item>[a-z][a-z0-9'& -]{0,32}?)\s+"
    r"(?:₱|php\s*|p\s*)?(?P<amount>\d[\d,]*(?:\.\d{1,2})?)\s*(?:k\b|thousand\b)?"
    r"(?:\s+(?:php|pesos?|bucks?))?"
    r"(?:\s+(?:from\s+|via\s+|using\s+|with\s+|sa\s+)?(?P<wallet>[a-z][a-z0-9'&. -]{0,24}))?$",
    re.I,
)

# Narration / answers about the user themselves must never be parsed as
# "item + amount" purchases (e.g. "I am 23 years old" -> log_transaction).
_NARRATION_RE = re.compile(
    r"^(?:(?:i\s+am|i['’]m|im)\b|i\s+(?:was|feel|felt|think|thought|live|work|study|grew up|turned|just turned|graduated|believe|prefer)\b|"
    r"my\s+(?:age|job|work|story|name|birthday|goal|dream|family|life|age is)\b|"
    r"(?:today\s+)?i\s+(?:turned|feel|am)\b)",
    re.I,
)

_LOG_BLOCK_WORDS = {
    "i", "i'm", "im", "am", "was", "were", "years", "old", "age", "feel", "felt", "story",
    "should", "can", "could", "would", "will", "afford", "worth", "think", "advice",
    "budget", "transfer", "move", "empty", "clear", "reset", "set", "create", "rename",
    "delete", "remove", "edit", "change", "update", "add", "take", "withdraw", "deposit",
    "top", "borrow", "borrowed", "lend", "lent", "owe", "owed", "debt", "loan", "salary",
    "received", "receive", "got", "gave", "give", "refund", "refunded", "split", "save",
    "saving", "savings", "invest", "why", "how", "what", "when", "where", "who", "which",
    "is", "are", "do", "does", "did", "if", "or", "not", "please", "my", "the", "a", "an",
}


def _clean(message: str) -> str:
    text = " ".join((message or "").strip().split())
    text = re.sub(r"\s+(?:please|pls|po)$", "", text, flags=re.I)
    return text


_BUDGET_BULK_CONTEXT_RE = re.compile(
    r"\b(?:set|change|update|adjust|trim|cut|lower|reduce|budget|monthly\s+categories?)\b", re.I
)
_BUDGET_BULK_LINE_RE = re.compile(
    r"^\s*(?:[-*•]\s*)?(?P<cat>[A-Za-z][A-Za-z0-9 &/'.-]{1,30}?)\s*"
    r"(?:₱|php\s*|p\s*)?\d[\d,]*(?:\.\d+)?\s*(?:→|->|=>|\bto\b)\s*"
    r"(?:₱|php\s*|p\s*)?(?P<new>\d[\d,]*(?:\.\d+)?)\b",
    re.I | re.M,
)


def _bulk_budget_actions(message: str) -> list[dict]:
    """Parse 'Category ₱old → ₱new' budget-edit lists (e.g. pasted plan trims)."""
    original = message or ""
    if not _BUDGET_BULK_CONTEXT_RE.search(original):
        return []
    actions: list[dict] = []
    for m in _BUDGET_BULK_LINE_RE.finditer(original):
        cat = " ".join(m.group("cat").split()).strip(" -:*")
        if not cat or len(cat) > 40:
            continue
        try:
            amount = float(m.group("new").replace(",", ""))
        except ValueError:
            continue
        if amount <= 0:
            continue
        actions.append({"action_type": "set_budget", "raw_segment": f"set {cat} budget to {amount:g}"})
        if len(actions) >= 12:
            break
    return actions


def fast_actions(user_id: str, message: str) -> list[dict] | None:
    """Return a single-action list for obvious intents, else None."""
    text = _clean(message)
    if not text:
        return None
    bulk_budget = _bulk_budget_actions(message)
    if bulk_budget:
        return bulk_budget
    if _MULTI_RE.search(text):
        if _QUESTION_START_RE.match(text) and not _APP_COMMAND_RE.search(text):
            return [{"action_type": "advice", "raw_segment": text}]
        return None

    if _ADVICE_RE.search(text):
        return [{"action_type": "advice", "raw_segment": text}]

    if _GREETING_RE.match(text):
        if len(text.split()) <= 6:
            return [{"action_type": "chat", "raw_segment": text}]
        return None

    if _BUDGET_SET_RE.match(text):
        return [{"action_type": "set_budget", "raw_segment": text}]
    if _BUDGET_DELETE_RE.match(text):
        return [{"action_type": "delete_budget", "raw_segment": text}]
    if _BUDGET_ZERO_RE.match(text):
        return [{"action_type": "zero_budget", "raw_segment": text}]

    # Wallet commands the local parser already understands (no LLM needed at all).
    try:
        from app.services import wallet_backend

        if wallet_backend.available():
            wallets = wallet_backend.list_wallets(user_id)
            # "Can you transfer 500 from GCash to Cash?" is a command, not a
            # question to the advisor. Strip the polite request wrapper.
            wallet_text = re.sub(
                r"^(?:can|could|would|will)\s+you\s+(?:please\s+)?", "", text, flags=re.I
            ).strip()
            parsed = parse_wallet_action(wallet_text, wallets)
            if parsed is not None:
                if parsed.get("action") == "transfer" and parsed.get("verb") == "send" and not parsed.get("has_from"):
                    return None  # "send 500 to Maria" is a payment, not a transfer
                return [{"action_type": "wallet_action", "raw_segment": wallet_text}]
    except Exception:
        pass

    if _QUERY_RE.search(text):
        return [{"action_type": "query_transactions", "raw_segment": text}]

    # Personal statements / narration / answers go to the conversational
    # advisor, never the purchase parser.
    if _NARRATION_RE.match(text):
        return [{"action_type": "chat", "raw_segment": text}]

    # Simple single purchase: "coffee 150 gcash", "milk tea 85 gcash", "fries 100 php".
    if "?" not in text:
        words = [w.strip(".,!").lower() for w in text.split()]
        if not any(w in _LOG_BLOCK_WORDS for w in words):
            m = _LOG_RE.match(text)
            if m:
                amount = float(m.group("amount").replace(",", "") or 0)
                item = (m.group("item") or "").strip()
                if amount > 0 and item and len(item.split()) <= 5:
                    return [{"action_type": "log_transaction", "raw_segment": text}]

    # General money question -> advisor directly (one LLM call, no
    # decomposer). Personal spending queries were already caught above.
    if text.endswith("?") or _QUESTION_RE.match(text):
        return [{"action_type": "advice", "raw_segment": text}]

    return None
