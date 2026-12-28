"""Postgres-backed chat history + persistent per-account AI ask ledger.

Tables come from docs/migrations/2026-12-29_chat_threads_and_asks.sql.
Every helper raises ChatStoreUnavailable when Postgres / the tables are not
ready, so callers can fall back (local-only chat history, in-memory limits).
"""

from __future__ import annotations

import json
import logging
import re
import time
from typing import Any

logger = logging.getLogger("purch.chat_store")

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
MAX_TURNS = 80
MAX_LIST = 60
_avail: tuple[bool, float] | None = None
_AVAIL_TTL = 45.0


class ChatStoreUnavailable(RuntimeError):
    pass


class ThreadOwnedByOtherUser(PermissionError):
    pass


def _engine():
    try:
        from app.services import db_backend

        if not db_backend.USE_POSTGRES:
            return None
        return db_backend.get_engine()
    except Exception:
        return None


_POLICY = "coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id"
_SCHEMA_STATEMENTS = [
    "CREATE TABLE IF NOT EXISTS public.chat_threads ("
    "id text primary key, user_id text not null, title text not null default '', "
    "pinned boolean not null default false, generating boolean not null default false, "
    "turns jsonb not null default '[]'::jsonb, "
    "created_at timestamptz not null default now(), updated_at timestamptz not null default now())",
    "CREATE INDEX IF NOT EXISTS chat_threads_user_updated_idx ON public.chat_threads (user_id, updated_at desc)",
    "ALTER TABLE public.chat_threads ENABLE ROW LEVEL SECURITY",
    'DROP POLICY IF EXISTS "Chat threads: owner full access" ON public.chat_threads',
    f'CREATE POLICY "Chat threads: owner full access" ON public.chat_threads FOR ALL USING ({_POLICY}) WITH CHECK ({_POLICY})',
    "CREATE TABLE IF NOT EXISTS public.chat_asks ("
    "id bigserial primary key, user_id text not null, asked_at timestamptz not null default now())",
    "CREATE INDEX IF NOT EXISTS chat_asks_user_asked_idx ON public.chat_asks (user_id, asked_at desc)",
    "ALTER TABLE public.chat_asks ENABLE ROW LEVEL SECURITY",
    'DROP POLICY IF EXISTS "Chat asks: owner full access" ON public.chat_asks',
    f'CREATE POLICY "Chat asks: owner full access" ON public.chat_asks FOR ALL USING ({_POLICY}) WITH CHECK ({_POLICY})',
]


def ensure_schema(eng) -> bool:
    """Create the chat_threads / chat_asks tables on first use if the SQL
    migration hasn't been applied yet (idempotent, best-effort).

    Each statement runs in its own transaction: in PostgreSQL one failed
    statement aborts the whole transaction, which would otherwise roll back
    the CREATE TABLEs too when only a later RLS policy statement fails.
    """
    from sqlalchemy import text

    made = 0
    for stmt in _SCHEMA_STATEMENTS:
        try:
            with eng.begin() as conn:
                conn.execute(text(stmt))
            made += 1
        except Exception as exc:
            # e.g. RLS policy needs table owner; tables still work for the backend
            logger.warning(f"chat schema bootstrap statement skipped: {exc}")
    return made > 0


def _schema_ok(eng) -> bool:
    try:
        from sqlalchemy import text

        with eng.connect() as conn:
            conn.execute(text("SELECT 1 FROM chat_threads LIMIT 1"))
            conn.execute(text("SELECT 1 FROM chat_asks LIMIT 1"))
        return True
    except Exception:
        return False


def available() -> bool:
    global _avail
    now = time.time()
    if _avail and now - _avail[1] < _AVAIL_TTL:
        return _avail[0]
    ok = False
    eng = _engine()
    if eng is not None:
        ok = _schema_ok(eng)
        if not ok:
            ensure_schema(eng)
            ok = _schema_ok(eng)
    _avail = (ok, now)
    return ok


def latest_thread_messages(user_id: str, max_messages: int = 8) -> list[dict]:
    """Recent user/assistant messages from the account's latest saved chats
    (used as advisor memory on a fresh device when the request has no history)."""
    try:
        for meta in list_threads(user_id)[:2]:
            th = get_thread(user_id, meta["id"])
            if not th:
                continue
            out: list[dict] = []
            for turn in (th.get("turns") or [])[-4:]:
                try:
                    versions = turn.get("versions") or []
                    v = versions[int(turn.get("active", 0))]
                    text = str(v.get("text") or "").strip()
                    if text:
                        out.append({"role": "user", "content": text})
                    ans = v.get("answer") or {}
                    if ans.get("text"):
                        out.append({"role": "assistant", "content": str(ans["text"])})
                except Exception:
                    continue
            if out:
                return out[-max_messages:]
    except Exception:
        pass
    return []


def valid_id(thread_id: str) -> bool:
    return bool(_ID_RE.match(thread_id or ""))


def _require_engine():
    if not available():
        raise ChatStoreUnavailable("chat tables are not ready")
    eng = _engine()
    if eng is None:
        raise ChatStoreUnavailable("database unavailable")
    return eng


def _loads(value: Any) -> list:
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else []
        except ValueError:
            return []
    return []


def list_threads(user_id: str) -> list[dict]:
    from sqlalchemy import text

    eng = _require_engine()
    with eng.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT id, title, pinned, generating, jsonb_array_length(turns) AS turn_count, "
                "EXTRACT(EPOCH FROM updated_at) AS updated_s "
                "FROM chat_threads WHERE user_id = :uid ORDER BY updated_at DESC LIMIT :lim"
            ),
            {"uid": user_id, "lim": MAX_LIST},
        ).all()
    return [
        {
            "id": str(r[0]),
            "title": str(r[1] or ""),
            "pinned": bool(r[2]),
            "generating": bool(r[3]),
            "turnCount": int(r[4] or 0),
            "updatedAt": int(float(r[5] or 0) * 1000),
        }
        for r in rows
    ]


def get_thread(user_id: str, thread_id: str) -> dict | None:
    from sqlalchemy import text

    eng = _require_engine()
    with eng.connect() as conn:
        row = conn.execute(
            text(
                "SELECT id, title, pinned, generating, turns, "
                "EXTRACT(EPOCH FROM updated_at) AS updated_s "
                "FROM chat_threads WHERE id = :id AND user_id = :uid"
            ),
            {"id": thread_id, "uid": user_id},
        ).first()
    if row is None:
        return None
    return {
        "id": str(row[0]),
        "title": str(row[1] or ""),
        "pinned": bool(row[2]),
        "generating": bool(row[3]),
        "turns": _loads(row[4]),
        "updatedAt": int(float(row[5] or 0) * 1000),
    }


def upsert_thread(
    user_id: str, thread_id: str, title: str, pinned: bool, generating: bool, turns: list
) -> dict:
    from sqlalchemy import text

    eng = _require_engine()
    clean_turns = turns[-MAX_TURNS:]
    payload = json.dumps(clean_turns, ensure_ascii=False, separators=(",", ":"))
    with eng.begin() as conn:
        row = conn.execute(
            text(
                "INSERT INTO chat_threads (id, user_id, title, pinned, generating, turns, created_at, updated_at) "
                "VALUES (:id, :uid, :title, :pinned, :gen, CAST(:turns AS jsonb), now(), now()) "
                "ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, pinned = EXCLUDED.pinned, "
                "generating = EXCLUDED.generating, turns = EXCLUDED.turns, updated_at = now() "
                "WHERE chat_threads.user_id = EXCLUDED.user_id "
                "RETURNING EXTRACT(EPOCH FROM updated_at) AS updated_s"
            ),
            {
                "id": thread_id,
                "uid": user_id,
                "title": (title or "")[:120],
                "pinned": bool(pinned),
                "gen": bool(generating),
                "turns": payload,
            },
        ).first()
        if row is None:
            # id exists, owned by a different account
            mine = conn.execute(
                text("SELECT 1 FROM chat_threads WHERE id = :id AND user_id = :uid"),
                {"id": thread_id, "uid": user_id},
            ).first()
            if mine is None:
                raise ThreadOwnedByOtherUser("thread belongs to another account")
            row = conn.execute(
                text("SELECT EXTRACT(EPOCH FROM updated_at) FROM chat_threads WHERE id = :id"),
                {"id": thread_id},
            ).first()
    return {"id": thread_id, "updatedAt": int(float(row[0] or 0) * 1000) if row else 0}


def delete_thread(user_id: str, thread_id: str) -> bool:
    from sqlalchemy import text

    eng = _require_engine()
    with eng.begin() as conn:
        res = conn.execute(
            text("DELETE FROM chat_threads WHERE id = :id AND user_id = :uid"),
            {"id": thread_id, "uid": user_id},
        )
        return int(res.rowcount or 0) > 0


# --------------------------------------------------------------------------- #
# Persistent ask ledger (same rolling windows as rate_limit.py)
# --------------------------------------------------------------------------- #
def _snapshot(events: list[float], now: float) -> dict:
    from app.services import rate_limit as rl

    events = sorted(events)
    last_5h = [ts for ts in events if ts > now - rl.WINDOW_5H]
    used_5h = len(last_5h)
    used_day = len(events)
    rem_5h = max(rl.LIMIT_5H - used_5h, 0)
    rem_day = max(rl.LIMIT_DAY - used_day, 0)
    blocked_by = ""
    if rem_5h <= 0:
        blocked_by = "5h"
    if rem_day <= 0:
        blocked_by = "day" if not blocked_by else "both"
    return {
        "used_5h": used_5h,
        "limit_5h": rl.LIMIT_5H,
        "remaining_5h": rem_5h,
        "reset_5h": (last_5h[0] + rl.WINDOW_5H) if last_5h else None,
        "used_day": used_day,
        "limit_day": rl.LIMIT_DAY,
        "remaining_day": rem_day,
        "reset_day": (events[0] + rl.WINDOW_DAY) if events else None,
        "blocked": bool(blocked_by),
        "blocked_by": blocked_by,
    }


def _day_events(conn, user_id: str, now: float) -> list[float]:
    from sqlalchemy import text

    from app.services import rate_limit as rl

    rows = conn.execute(
        text(
            "SELECT EXTRACT(EPOCH FROM asked_at) FROM chat_asks "
            "WHERE user_id = :uid AND asked_at > to_timestamp(:cut) ORDER BY asked_at ASC"
        ),
        {"uid": user_id, "cut": now - rl.WINDOW_DAY},
    ).all()
    return [float(r[0]) for r in rows if r[0] is not None]


def asks_snapshot(user_id: str, now: float | None = None) -> dict:
    eng = _require_engine()
    now = time.time() if now is None else now
    with eng.begin() as conn:
        events = _day_events(conn, user_id, now)
    return _snapshot(events, now)


def asks_consume(user_id: str, now: float | None = None) -> tuple[bool, dict]:
    from sqlalchemy import text

    from app.services import rate_limit as rl

    eng = _require_engine()
    now = time.time() if now is None else now
    with eng.begin() as conn:
        events = _day_events(conn, user_id, now)
        snap = _snapshot(events, now)
        if snap["blocked"]:
            return False, snap
        conn.execute(
            text("INSERT INTO chat_asks (user_id, asked_at) VALUES (:uid, to_timestamp(:ts))"),
            {"uid": user_id, "ts": now},
        )
        # occasional cleanup of this user's old rows (keeps the ledger small)
        conn.execute(
            text("DELETE FROM chat_asks WHERE user_id = :uid AND asked_at <= to_timestamp(:cut)"),
            {"uid": user_id, "cut": now - rl.WINDOW_DAY - 3600},
        )
        events.append(now)
        return True, _snapshot(events, now)
