import difflib
import json
from datetime import date, timedelta

from llm.context import user_content
from llm.groq_client import get_client, THINKING_MODEL
from llm.extraction import CATEGORIES

PERIODS = [
    "today",
    "yesterday",
    "this_week",
    "last_week",
    "this_month",
    "last_month",
    "this_year",
    "all_time",
]

QUERY_TOOL = {
    "type": "function",
    "function": {
        "name": "extract_query_filters",
        "description": "Extract filters from a natural language spending question.",
        "parameters": {
            "type": "object",
            "properties": {
                "category": {
                    "type": "string",
                    "description": (
                        "Category to filter by as plain text, matching one of the "
                        "user's existing categories when it reasonably fits. Use "
                        "'all' if no category is mentioned. If the user names a "
                        "category that clearly isn't in their list, return what "
                        "they said and the caller will tell them which categories "
                        "they actually have."
                    ),
                },
                "category_mode": {
                    "type": "string",
                    "enum": ["include", "exclude"],
                    "description": (
                        "'include' for normal filtering (e.g. 'food transactions'). "
                        "'exclude' when the user says 'non-food', 'not food', "
                        "'excluding food', etc. — meaning everything EXCEPT that category."
                    ),
                },
                "period": {
                    "type": "string",
                    "enum": PERIODS,
                    "description": "Time range implied by the question. Default to 'all_time' if unclear.",
                },
                "query_type": {
                    "type": "string",
                    "enum": ["total_spent", "budget_remaining", "list_transactions"],
                    "description": (
                        "'total_spent' for how much was spent, 'budget_remaining' "
                        "for how much budget is left, 'list_transactions' for "
                        "show/list recent purchases."
                    ),
                },
                "limit": {
                    "type": "integer",
                    "description": "Number of most recent transactions to return, if specified. 0 if not specified.",
                },
                "item_hint": {
                    "type": "string",
                    "description": "Specific item keyword if the user asks about one thing, e.g. 'breakfast', 'coffee'. Empty string if they're asking about a category or everything in general.",
                },
            },
            "required": ["category", "category_mode", "period", "query_type", "limit", "item_hint"],
        },
    },
}

SYSTEM_PROMPT = """You extract filters from a spending question so it can be
queried against a database. Always call extract_query_filters.
Understand casual, mixed-language English/Taglish/Filipino wording and typos.
If no category is mentioned, use "all". If no time period is mentioned, use "all_time".
If the user asks about a SPECIFIC item (e.g. "breakfast", "coffee", "that keyboard"),
set item_hint to that word — this takes priority over category guessing.
If they ask about a category in general (e.g. "food spending"), leave item_hint empty.
Map the user's category wording onto one of their existing categories when it is
reasonably close; otherwise return their wording as-is so the caller can explain
which categories exist."""


def _today() -> date:
    try:
        from app.services.time_utils import today_in_timezone

        return today_in_timezone("")
    except Exception:
        return date.today()


def match_category(hint: str, categories: list[str]) -> str | None:
    """Match a free-text category hint to one of the user's real categories."""
    raw = (hint or "").strip()
    if not raw or raw.lower() in ("all", "any", "everything", "none", "overall"):
        return None
    exact = {c.lower(): c for c in categories}
    if raw.lower() in exact:
        return exact[raw.lower()]
    close = difflib.get_close_matches(raw.lower(), exact.keys(), n=1, cutoff=0.75)
    if close:
        return exact[close[0]]
    return None


def period_bounds(period: str, today: date | None = None) -> tuple[str | None, str | None]:
    """Convert a named period into inclusive ISO start/end dates."""
    today = today or _today()
    if period == "today":
        return today.isoformat(), today.isoformat()
    if period == "yesterday":
        day = today - timedelta(days=1)
        return day.isoformat(), day.isoformat()
    if period == "this_week":
        start = today - timedelta(days=today.weekday())
        return start.isoformat(), today.isoformat()
    if period == "last_week":
        start = today - timedelta(days=today.weekday() + 7)
        end = start + timedelta(days=6)
        return start.isoformat(), end.isoformat()
    if period == "this_month":
        return today.replace(day=1).isoformat(), today.isoformat()
    if period == "last_month":
        first = today.replace(day=1)
        end = first - timedelta(days=1)
        return end.replace(day=1).isoformat(), end.isoformat()
    if period == "this_year":
        return date(today.year, 1, 1).isoformat(), today.isoformat()
    return None, None


def extract_query_filters(
    message: str,
    categories: list[str] | None = None,
    history: list[dict] | None = None,
) -> dict:
    """Returns filters ready to use in a DB query."""
    client = get_client()
    known = [c for c in (categories or []) if c]
    prompt = SYSTEM_PROMPT
    if known:
        prompt += f"\n\nThe user's existing categories: {', '.join(known)}."
    else:
        prompt += "\n\nThe user has no saved categories yet."
    response = client.chat.completions.create(
        model=THINKING_MODEL,
        messages=[
            {"role": "system", "content": prompt},
            {"role": "user", "content": user_content(message, history)},
        ],
        tools=[QUERY_TOOL],
        tool_choice={"type": "function", "function": {"name": "extract_query_filters"}},
        #reasoning_effort="low",
    )
    args = json.loads(response.choices[0].message.tool_calls[0].function.arguments)

    raw_category = str(args.get("category") or "all").strip()
    category_mode = args.get("category_mode", "include")
    if category_mode not in ("include", "exclude"):
        category_mode = "include"
    period = args.get("period", "all_time")
    if period not in PERIODS:
        period = "all_time"

    category: str | None = None
    category_hint = ""
    unclear = False
    low = raw_category.lower()
    if low == "unclear":
        unclear = True
    elif low not in ("", "all", "any", "everything", "none", "overall"):
        category_hint = raw_category
        if known:
            category = match_category(raw_category, known)
            unclear = category is None
        else:
            category = raw_category.title() if raw_category.lower() in {c.lower() for c in CATEGORIES} else raw_category

    start_date, end_date = period_bounds(period)

    return {
        "category": category,
        "category_hint": category_hint,
        "categories": known,
        "category_mode": category_mode,
        "is_unclear": unclear,
        "start_date": start_date,
        "end_date": end_date,
        "query_type": args.get("query_type", "total_spent"),
        "limit": args.get("limit") or None,
        "item_hint": args.get("item_hint") or None,
    }
