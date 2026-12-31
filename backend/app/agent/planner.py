"""Compatibility facade over the single turn-planning module (agent.router)."""

from __future__ import annotations

import logging

from agent.router import LANGUAGES, _as_bool, _clean_query, route_message

logger = logging.getLogger("purch.planner")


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
    return route_message(message, history)


def plan_or_fallback(message: str, history: list[dict] | None = None) -> dict:
    """Planner first; keyword lookup only if the planning call itself fails."""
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
