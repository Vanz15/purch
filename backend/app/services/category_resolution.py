"""Resolves a free-text category guess from the LLM against a user's real
categories, instead of forcing everything into the fixed CATEGORIES enum.

Example: a message mentions "Family" and the user already has a Family
budget -> resolves to "Family". If no such category exists anywhere for
this user, falls back to a fixed-list match, then "Other" as a last
resort. This is what lets "gave my mother allowance worth 200 pesos" land
under an existing "Family" budget instead of always dumping into "Other".
"""
from __future__ import annotations

import difflib
import html

from db.models import get_user_categories
from llm.extraction import CATEGORIES


def _user_profile_names(user_id: str) -> list[str]:
    """Budget categories + commitments (e.g. Tithes & Offering) the user set up."""
    try:
        from app.services.advisor_context import _load_profile

        p = _load_profile(user_id) or {}
        names: list[str] = []
        for c in p.get("categories") or []:
            if isinstance(c, dict) and c.get("name"):
                names.append(html.unescape(str(c["name"])))
        for c in p.get("commitments") or []:
            if isinstance(c, dict) and c.get("name"):
                names.append(html.unescape(str(c["name"])))
        return names
    except Exception:
        return []


def resolve_category(user_id: str, category_hint: str) -> str:
    hint = " ".join(html.unescape(category_hint or "").split()).strip().lower()
    if not hint:
        return "Other"

    existing = [html.unescape(str(c)) for c in (get_user_categories(user_id) or [])]
    existing.extend(_user_profile_names(user_id))
    existing = list(dict.fromkeys(c for c in existing if c))
    existing_lower = {c.lower(): c for c in existing}

    # Exact match against the user's own categories first.
    if hint in existing_lower:
        return existing_lower[hint]

    # Fuzzy match — catches near-misses like "familly" or "fam".
    close = difflib.get_close_matches(hint, existing_lower.keys(), n=1, cutoff=0.75)
    if close:
        return existing_lower[close[0]]

    # No user category matched — fall back to the fixed list.
    title_cased = hint.strip().title()
    if title_cased in CATEGORIES:
        return title_cased

    return "Other"
