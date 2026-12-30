"""Model-driven planner for advice/questions.

Replaces keyword gates for understanding: the model reads the user's message
(in English, Tagalog/Filipino, or Taglish) plus recent history and decides the
reply language, whether personal money data is needed, and up to two clean
generic web search queries. Keyword lookup remains only as a failure fallback.
"""

from __future__ import annotations

import json
import logging
import re

from llm.context import user_content
from llm.groq_client import THINKING_MODEL, get_client

logger = logging.getLogger("purch.planner")

LANGUAGES = ("english", "filipino", "taglish")

PLAN_TOOL = {
    "type": "function",
    "function": {
        "name": "plan_response",
        "description": "Plan how Purch answers the user's message.",
        "parameters": {
            "type": "object",
            "properties": {
                "language": {
                    "type": "string",
                    "enum": list(LANGUAGES),
                    "description": "Language the user wrote in; reply in this language.",
                },
                "needs_personal_data": {
                    "type": "boolean",
                    "description": (
                        "True only when the answer needs the user's own money data "
                        "(balances, budgets, spending, debts, goals, affordability, personalized advice). "
                        "False for greetings, general knowledge, live market/news lookups, math, logging."
                    ),
                },
                "search_queries": {
                    "type": "array",
                    "maxItems": 2,
                    "items": {"type": "string"},
                    "description": (
                        "0-2 short generic web queries when the reply needs current/live/verifiable "
                        "external facts or a recommendation depends on current conditions. Empty for "
                        "pure explainers, greetings, personal-data-only questions, math, logging."
                    ),
                },
            },
            "required": ["language", "needs_personal_data", "search_queries"],
        },
    },
}

SYSTEM_PROMPT = """You plan the next reply for Purch, a personal finance assistant.
The user may write in English, Tagalog/Filipino, Taglish, or messy shorthand.
Understand meaning - there are no keyword rules.

Focus ONLY on the CURRENT MESSAGE. Earlier turns are background context: if the
current message changes topic (e.g. from credit-card advice to setting budgets),
ignore the previous topic and never copy its search queries. Never plan to repeat
an earlier answer unless the user explicitly asks to repeat it.

Call plan_response with:
- language: english | filipino | taglish (match how the user wrote).
- needs_personal_data: true only if the answer needs the user's own records or
  personalized advice (balances, budgets, spending, debts, goals, affordability).
  false for greetings, general knowledge, pure live data/news lookups, math, logging.
- search_queries: 0-2 short, generic web search queries (prefer concise English terms).
  Search when the answer needs current/live/verifiable external facts:
  prices, exchange rates, crypto prices, inflation/CPI, BSP/policy/lending rates, GDP,
  unemployment, news, forecasts, product prices, contribution/tax tables, market conditions.
  Also search when advice depends on current market conditions
  ("should I invest in bitcoin now?" -> live price + outlook/news).
  Do NOT search for greetings, pure explainers ("how does bitcoin work?"),
  personal spending/balance/budget questions, math, logging commands, or timeless advice.

PRIVACY: search_queries must stay generic. Never put the user's name, email,
wallet names, balances, debt amounts, income, or any amounts/personal details
from the message or history into a search query.

Examples:
"Magkano ang inflation ngayon sa Pilipinas?" ->
  language=filipino, needs_personal_data=false, search_queries=["Philippines inflation rate today"]
"Ok ba mag-invest sa bitcoin ngayon?" ->
  language=taglish, needs_personal_data=true, search_queries=["bitcoin price today", "bitcoin market outlook"]
"Explain how bitcoin works and would you recommend it to my finances investing to it given that it is low and projected to rise in 4 years?" ->
  language=english, needs_personal_data=true, search_queries=["bitcoin price today", "bitcoin outlook"]
"Explain how bitcoin works" ->
  language=english, needs_personal_data=false, search_queries=[]
"Magkano ang pera ko ngayon?" ->
  language=filipino, needs_personal_data=true, search_queries=[]
"hi" ->
  language=english, needs_personal_data=false, search_queries=[]

Always call plan_response."""


def _as_bool(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("true", "yes", "1")
    return bool(value)


def _clean_query(value: object) -> str:
    if not isinstance(value, str):
        return ""
    q = " ".join(value.split()).strip()
    # Basic privacy scrub: never send emails or phone numbers to web search.
    q = re.sub(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b", " ", q)
    q = re.sub(r"\+?\d[\d\s-]{8,}\d", " ", q)
    return " ".join(q.split())[:160]


def coerce_plan(data: object) -> dict:
    data = data if isinstance(data, dict) else {}
    language = str(data.get("language") or "").strip().lower()
    if language not in LANGUAGES:
        language = "english"
    queries: list[str] = []
    raw_queries = data.get("search_queries")
    if isinstance(raw_queries, list):
        for raw in raw_queries:
            q = _clean_query(raw)
            if q and q not in queries:
                queries.append(q)
            if len(queries) >= 2:
                break
    return {
        "language": language,
        "needs_personal_data": _as_bool(data.get("needs_personal_data")),
        "search_queries": queries,
        "fallback": _as_bool(data.get("fallback")),
    }


def plan_turn(message: str, history: list[dict] | None = None) -> dict:
    """One structured planner call. Raises on LLM/parse failure."""
    client = get_client()
    response = client.chat.completions.create(
        model=THINKING_MODEL,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_content(message, history)},
        ],
        tools=[PLAN_TOOL],
        tool_choice={"type": "function", "function": {"name": "plan_response"}},
        timeout=20.0,
    )
    choices = getattr(response, "choices", None) or []
    if not choices:
        raise RuntimeError("planner returned no choices")
    message_obj = getattr(choices[0], "message", None)
    tool_calls = getattr(message_obj, "tool_calls", None) or []
    if not tool_calls:
        raise RuntimeError("planner returned no plan_response call")
    args = json.loads(tool_calls[0].function.arguments)
    if not isinstance(args, dict):
        raise RuntimeError("planner returned invalid plan")
    return coerce_plan(args)


def plan_or_fallback(message: str, history: list[dict] | None = None) -> dict:
    """Planner first; old keyword lookup only if the planner itself fails."""
    try:
        return plan_turn(message, history)
    except Exception as exc:
        logger.warning("planner failed, using keyword fallback: %s: %s", type(exc).__name__, exc)
        try:
            from app.services import web_lookup

            query = web_lookup.resolve_query(message, history)
        except Exception:
            query = ""
        return {
            "language": "english",
            "needs_personal_data": True,
            "search_queries": [query] if query else [],
            "fallback": True,
        }
