"""Server-side tools chosen by the planner.

The planner sees only the user's message + recent history; it never gets DB
access or the user's money snapshot. Tools run here scoped by user_id:
- personal_snapshot(user_id): compact user money snapshot (only if plan asks)
- finance_search(query): live FX/crypto/macro + news + source links
External search queries are generic planner queries and never carry the snapshot.
"""

from __future__ import annotations

import logging

logger = logging.getLogger("purch.tools")


def personal_snapshot(user_id: str) -> str:
    try:
        from app.services.advisor_context import build_user_snapshot

        return build_user_snapshot(user_id) or ""
    except Exception as exc:
        logger.exception(f"personal_snapshot tool failed: {exc}")
        return ""


def finance_search(query: str) -> dict:
    from app.services import web_lookup

    return web_lookup.search_web_bundle(query)


def run_plan_tools(user_id: str, plan: dict) -> dict:
    """Execute the tools allowed by a planner plan; returns context/web/sources."""
    context = ""
    tools_used: list[str] = []

    if plan.get("needs_personal_data"):
        tools_used.append("personal_snapshot")
        context = personal_snapshot(user_id)
    else:
        # Small baseline profile (name, age, pay schedule, EF status) so the
        # assistant can tailor tone/suggestions without loading money balances.
        try:
            from app.services.advisor_context import profile_card

            context = profile_card(user_id) or ""
        except Exception:
            context = ""

    web_texts: list[str] = []
    sources: list[dict] = []
    seen_urls: set[str] = set()
    for query in (plan.get("search_queries") or [])[:2]:
        query = str(query or "").strip()
        if not query:
            continue
        if "finance_search" not in tools_used:
            tools_used.append("finance_search")
        try:
            bundle = finance_search(query)
        except Exception as exc:
            logger.warning(
                "finance_search tool failed: query=%r %s: %s",
                query[:120],
                type(exc).__name__,
                exc,
            )
            continue
        text = str((bundle or {}).get("text") or "")
        if text:
            web_texts.append(text)
        for src in (bundle or {}).get("sources") or []:
            url = str((src or {}).get("url") or "")
            if url and url not in seen_urls:
                seen_urls.add(url)
                sources.append(src)

    return {
        "context": context,
        "web_text": "\n".join(web_texts),
        "sources": sources,
        "tools_used": tools_used,
    }
